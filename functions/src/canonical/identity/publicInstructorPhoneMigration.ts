import {
  InstructorIdSchema,
  LIVE_CANONICAL_READ_SCOPE,
  PublicInstructorPhoneSchema,
  documentMatchesReadScope,
  nextAggregateRevision,
  parseInstructorCatalogRevision,
} from '@ski-academy/shared-domain';
import { Timestamp, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';

/** The same bound as the instructor catalogue read. */
const INSTRUCTOR_LIMIT = 200;

/**
 * A confirmation by the instructor. The old field proves nothing by itself, so
 * every record names who confirmed, when, and the end of the confirmed number.
 */
export const PublicPhoneDecisionsSchema = z
  .array(
    z
      .object({
        instructorId: InstructorIdSchema,
        publish: z.literal(true),
        numberEndsWith: z.string().regex(/^[0-9]{4}$/),
        confirmedBy: z.string().trim().min(1).max(200),
        confirmedAt: z.iso.date(),
      })
      .strict()
  )
  .min(1)
  .max(INSTRUCTOR_LIMIT)
  .refine((items) => new Set(items.map((item) => item.instructorId)).size === items.length, {
    message: 'An instructor is listed twice',
  });
export type PublicPhoneDecisions = z.output<typeof PublicPhoneDecisionsSchema>;

export type PublicPhoneRefusal =
  | 'not_found'
  | 'not_live'
  | 'already_published'
  | 'no_previous_number'
  | 'invalid_format'
  | 'number_mismatch';

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const lastDigits = (phone: string) => phone.replace(/[^0-9]/g, '').slice(-4);

function refusal(
  snapshot: DocumentSnapshot,
  numberEndsWith: string
): PublicPhoneRefusal | undefined {
  const data = snapshot.data();
  if (!data) return 'not_found';
  if (!documentMatchesReadScope(LIVE_CANONICAL_READ_SCOPE, data)) return 'not_live';
  if (text(data.publicPhoneNumber)) return 'already_published';
  const previous = text(data.phoneNumber);
  if (!previous) return 'no_previous_number';
  if (!PublicInstructorPhoneSchema.safeParse(previous).success) return 'invalid_format';
  if (lastDigits(previous) !== numberEndsWith) return 'number_mismatch';
  return undefined;
}

/** Read-only. Numbers are masked: the report is safe to keep. */
export async function planPublicInstructorPhones(firestore: Firestore) {
  const snapshot = await firestore
    .collection('instructors')
    .limit(INSTRUCTOR_LIMIT + 1)
    .get();
  if (snapshot.size > INSTRUCTOR_LIMIT) throw new Error('Too many instructors for one plan');
  const live = snapshot.docs.filter((doc) =>
    documentMatchesReadScope(LIVE_CANONICAL_READ_SCOPE, doc.data())
  );
  const waiting = live.filter(
    (doc) => text(doc.get('phoneNumber')) && !text(doc.get('publicPhoneNumber'))
  );
  return {
    instructors: live.length,
    alreadyPublished: live.filter((doc) => text(doc.get('publicPhoneNumber'))).length,
    withoutAnyNumber: live.filter(
      (doc) => !text(doc.get('phoneNumber')) && !text(doc.get('publicPhoneNumber'))
    ).length,
    needConfirmation: waiting.map((doc) => ({
      instructorId: doc.id,
      previousNumberEndsWith: lastDigits(text(doc.get('phoneNumber'))),
      validFormat: PublicInstructorPhoneSchema.safeParse(text(doc.get('phoneNumber'))).success,
    })),
  };
}

export async function checkPublicInstructorPhones(
  firestore: Firestore,
  decisions: PublicPhoneDecisions
) {
  const documents = await firestore.getAll(
    ...decisions.map(({ instructorId }) => firestore.doc(`instructors/${instructorId}`))
  );
  return decisions.map((decision, index) => ({
    instructorId: decision.instructorId,
    refusal: refusal(documents[index]!, decision.numberEndsWith) ?? null,
  }));
}

/**
 * One transaction: either every confirmed number is published or none is. The
 * private number stays where it is.
 */
export async function applyPublicInstructorPhones(
  firestore: Firestore,
  decisions: PublicPhoneDecisions
): Promise<{ readonly published: readonly string[] }> {
  return firestore.runTransaction(async (tx) => {
    const documents = await tx.getAll(
      ...decisions.map(({ instructorId }) => firestore.doc(`instructors/${instructorId}`))
    );
    const refused = decisions.flatMap((decision, index) => {
      const reason = refusal(documents[index]!, decision.numberEndsWith);
      return reason ? [`${decision.instructorId}: ${reason}`] : [];
    });
    if (refused.length) throw new Error(`Nothing was changed. Refused: ${refused.join(', ')}`);
    for (const document of documents) {
      tx.update(document.ref, {
        publicPhoneNumber: text(document.get('phoneNumber')),
        revision: nextAggregateRevision(parseInstructorCatalogRevision(document.data()!)),
        updatedAt: Timestamp.now(),
      });
    }
    return { published: decisions.map(({ instructorId }) => instructorId) };
  });
}
