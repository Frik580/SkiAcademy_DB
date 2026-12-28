import { describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AccountIdSchema,
  BookingIdSchema,
  CourseEnrollmentIdSchema,
  CourseIdSchema,
  InstructorIdSchema,
  ParticipantIdSchema,
  PaymentIdSchema,
} from '@ski-academy/shared-domain';
import { createReadModelRequestContext } from './readModelRequestContext';
import { requireLiveAccount } from '../scope/liveAccount';

const ATTENDANCES_FOR_ENROLLMENTS_CONTRACT_VIOLATION =
  'ReadModelRequestContext.attendancesForEnrollments internal contract violation: enrollmentIds must be non-empty and at most 30';

function enrollmentId(suffix: string) {
  return CourseEnrollmentIdSchema.parse(`course_enrollment_${suffix}`);
}

function countingFirestore() {
  const reads = new Map<string, number>();
  const count = (key: string) => reads.set(key, (reads.get(key) ?? 0) + 1);

  const collection = (path: string) => {
    const query = {
      where: () => query,
      orderBy: () => query,
      startAfter: () => query,
      limit: () => query,
      get: async () => {
        count(`query:${path}`);
        await Promise.resolve();
        return { docs: [], empty: true, size: 0 };
      },
    };
    return {
      ...query,
      doc: (id: string) => ({
        get: async () => {
          count(`doc:${path}/${id}`);
          await Promise.resolve();
          return { id, exists: true, data: () => ({ id }) };
        },
      }),
    };
  };

  const firestore = {
    collection,
    doc: (path: string) => ({
      get: async () => {
        count(`doc:${path}`);
        await Promise.resolve();
        return { id: path.split('/').at(-1), exists: true, data: () => ({}) };
      },
    }),
    getAll: async (...refs: Array<{ get: () => Promise<unknown> }>) =>
      Promise.all(refs.map((ref) => ref.get())),
  } as unknown as Firestore;

  return { firestore, reads };
}

function accountFirestore(extra: Record<string, unknown> = {}) {
  const at = { seconds: 1_767_225_600, nanoseconds: 0 };
  const profile = {
    accountId: 'account_shared_read',
    role: 'user',
    lifecycle: { status: 'active' },
    revision: 1,
    createdAt: at,
    updatedAt: at,
    audit: {
      createdByCommandId: 'command_shared_read',
      lastChangedByCommandId: 'command_shared_read',
      correlationId: 'correlation_shared_read',
    },
    ...extra,
  };
  let reads = 0;
  const firestore = {
    collection: () => ({
      doc: (id: string) => ({
        get: async () => {
          reads += 1;
          return { id, exists: true, data: () => profile };
        },
      }),
    }),
  } as unknown as Firestore;
  return { firestore, reads: () => reads };
}

describe('ReadModelRequestContext', () => {
  it('uses one Account read for the live check and for the profile', async () => {
    const accountId = AccountIdSchema.parse('account_shared_read');
    const { firestore, reads } = accountFirestore();
    const context = createReadModelRequestContext(firestore);
    await requireLiveAccount(firestore, accountId, context);
    expect((await context.account(accountId)).data()).toMatchObject({ accountId });
    expect(reads()).toBe(1);
  });

  it('refuses a former TestActor on the shared Account read, whatever was read first', async () => {
    const accountId = AccountIdSchema.parse('account_shared_read');
    const { firestore, reads } = accountFirestore({
      dataScope: 'test',
      testSessionId: 'test_session_shared_read',
    });
    const context = createReadModelRequestContext(firestore);
    // Every other check sees such an Account as a missing one.
    expect((await context.account(accountId)).exists).toBe(false);
    await expect(requireLiveAccount(firestore, accountId, context)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(reads()).toBe(1);
  });

  it('gives the error of a failed batch to every reader', async () => {
    const failure = new Error('firestore unavailable');
    const query = {
      where: () => query,
      limit: () => query,
      get: async () => Promise.reject(failure),
    };
    const firestore = {
      collection: () => ({ ...query, doc: (id: string) => ({ id }) }),
      getAll: async () => Promise.reject(failure),
    } as unknown as Firestore;
    const context = createReadModelRequestContext(firestore);
    const ids = ['a', 'b'].map((id) => PaymentIdSchema.parse(`payment_failed_${id}`));
    await expect(context.loadPayments(ids)).rejects.toBe(failure);
    await expect(context.payment(ids[1]!)).rejects.toBe(failure);
    const bookingIds = ['a', 'b'].map((id) => BookingIdSchema.parse(`booking_failed_${id}`));
    await expect(context.loadBookingChangeRequests(bookingIds)).rejects.toBe(failure);
    await expect(context.loadBookingChangeRequests([bookingIds[0]!])).rejects.toBe(failure);
  });

  it('loads a list with one getAll and reuses it for single documents', async () => {
    const { firestore, reads } = countingFirestore();
    const context = createReadModelRequestContext(firestore);
    const ids = ['a', 'b', 'c'].map((id) => PaymentIdSchema.parse(`payment_batch_${id}`));
    await context.payment(ids[0]!);
    const snapshots = await context.loadPayments([...ids, ids[1]!]);
    await Promise.all(ids.map((id) => context.payment(id)));
    expect(snapshots.map((snapshot) => snapshot.id)).toEqual(ids);
    expect(ids.map((id) => reads.get(`doc:payments/${id}`))).toEqual([1, 1, 1]);
  });

  it('memoizes concurrent semantic document and CourseDays reads by exact id', async () => {
    const { firestore, reads } = countingFirestore();
    const context = createReadModelRequestContext(firestore);
    const instructorId = InstructorIdSchema.parse('instructor_request_memo_same');
    const actorId = AccountIdSchema.parse('account_request_memo_actor');
    const payerId = AccountIdSchema.parse('account_request_memo_payer');
    const courseId = CourseIdSchema.parse('course_request_memo_same');

    await Promise.all(Array.from({ length: 10 }, () => context.instructor(instructorId)));
    await Promise.all(Array.from({ length: 20 }, () => context.account(actorId)));
    await Promise.all(Array.from({ length: 6 }, () => context.course(courseId)));
    await Promise.all(Array.from({ length: 6 }, () => context.courseDays(courseId)));
    await Promise.all(Array.from({ length: 8 }, () => context.account(payerId)));

    expect(reads.get(`doc:instructors/${instructorId}`)).toBe(1);
    expect(reads.get(`doc:users/${actorId}`)).toBe(1);
    expect(reads.get(`doc:courses/${courseId}`)).toBe(1);
    expect(reads.get(`query:courses/${courseId}/days`)).toBe(1);
    expect(reads.get(`doc:users/${payerId}`)).toBe(1);
  });

  it('keeps different ids separate and discards memoized Promises between requests', async () => {
    const { firestore, reads } = countingFirestore();
    const firstInstructorId = InstructorIdSchema.parse('instructor_request_memo_first');
    const secondInstructorId = InstructorIdSchema.parse('instructor_request_memo_second');
    const paymentId = PaymentIdSchema.parse('payment_request_memo_same');

    const requestOne = createReadModelRequestContext(firestore);
    await Promise.all([
      requestOne.instructor(firstInstructorId),
      requestOne.instructor(secondInstructorId),
      requestOne.payment(paymentId),
      requestOne.payment(paymentId),
    ]);

    const requestTwo = createReadModelRequestContext(firestore);
    await requestTwo.instructor(firstInstructorId);
    await requestTwo.payment(paymentId);

    expect(reads.get(`doc:instructors/${firstInstructorId}`)).toBe(2);
    expect(reads.get(`doc:instructors/${secondInstructorId}`)).toBe(1);
    expect(reads.get(`doc:payments/${paymentId}`)).toBe(2);
  });

  it('rejects empty and oversized enrollment id batches for attendancesForEnrollments', async () => {
    const { firestore, reads } = countingFirestore();
    const context = createReadModelRequestContext(firestore);
    const thirty = Array.from({ length: 30 }, (_, index) =>
      enrollmentId(`batch_${String(index).padStart(2, '0')}`)
    );
    const thirtyOne = [...thirty, enrollmentId('batch_30')];

    expect(() => context.attendancesForEnrollments([])).toThrow(
      ATTENDANCES_FOR_ENROLLMENTS_CONTRACT_VIOLATION
    );
    expect(() => context.attendancesForEnrollments(thirtyOne)).toThrow(
      ATTENDANCES_FOR_ENROLLMENTS_CONTRACT_VIOLATION
    );

    await context.attendancesForEnrollments(thirty);
    expect(reads.get('query:attendance')).toBe(1);
  });

  it('reuses request-local attendance batch memo for the same id set in any order', async () => {
    const { firestore, reads } = countingFirestore();
    const context = createReadModelRequestContext(firestore);
    const a = enrollmentId('memo_a');
    const b = enrollmentId('memo_b');
    const c = enrollmentId('memo_c');

    await context.attendancesForEnrollments([a, b, c]);
    await context.attendancesForEnrollments([c, a, b]);

    expect(reads.get('query:attendance')).toBe(1);
  });

  it('does not reuse attendance batch memo across request contexts', async () => {
    const { firestore, reads } = countingFirestore();
    const a = enrollmentId('cross_a');
    const b = enrollmentId('cross_b');
    const c = enrollmentId('cross_c');

    const requestOne = createReadModelRequestContext(firestore);
    await requestOne.attendancesForEnrollments([a, b, c]);

    const requestTwo = createReadModelRequestContext(firestore);
    await requestTwo.attendancesForEnrollments([c, a, b]);

    expect(reads.get('query:attendance')).toBe(2);
  });

  it('loadParticipants batches missing ids with getAll and reuses the participant memo', async () => {
    const { firestore, reads } = countingFirestore();
    const context = createReadModelRequestContext(firestore);
    const first = ParticipantIdSchema.parse('participant_request_memo_a');
    const second = ParticipantIdSchema.parse('participant_request_memo_b');

    await context.loadParticipants([first, second, first]);
    await context.participant(first);
    await context.loadParticipants([second]);

    expect(reads.get(`doc:participants/${first}`)).toBe(1);
    expect(reads.get(`doc:participants/${second}`)).toBe(1);
  });

  it('allActiveManagementForAccount memoizes the drained active-management query', async () => {
    const { firestore, reads } = countingFirestore();
    const context = createReadModelRequestContext(firestore);
    const accountId = AccountIdSchema.parse('account_request_memo_mgmt');

    await context.allActiveManagementForAccount(accountId);
    await context.allActiveManagementForAccount(accountId);

    expect(reads.get('query:participant_management')).toBe(1);
  });
});
