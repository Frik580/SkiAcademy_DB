import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

type CompositeIndexField = {
  fieldPath: string;
  order?: 'ASCENDING' | 'DESCENDING';
  arrayConfig?: 'CONTAINS';
};

type CompositeIndex = {
  collectionGroup: string;
  queryScope: 'COLLECTION' | 'COLLECTION_GROUP';
  fields: CompositeIndexField[];
};

const firestoreIndexesPath = resolve(process.cwd(), 'firestore.indexes.json');
const firestoreIndexes = JSON.parse(readFileSync(firestoreIndexesPath, 'utf8')) as {
  indexes: CompositeIndex[];
  fieldOverrides: Array<{
    collectionGroup: string;
    fieldPath: string;
    indexes: Array<{
      order?: 'ASCENDING' | 'DESCENDING';
      queryScope: 'COLLECTION' | 'COLLECTION_GROUP';
      arrayConfig?: 'CONTAINS';
    }>;
  }>;
};

function canonicalIndex(index: CompositeIndex): string {
  return JSON.stringify({
    collectionGroup: index.collectionGroup,
    queryScope: index.queryScope,
    fields: index.fields.map((field) => ({
      fieldPath: field.fieldPath,
      ...(field.order !== undefined ? { order: field.order } : {}),
      ...(field.arrayConfig !== undefined ? { arrayConfig: field.arrayConfig } : {}),
    })),
  });
}

function hasExactCompositeIndex(indexes: CompositeIndex[], expected: CompositeIndex): boolean {
  const expectedCanonical = canonicalIndex(expected);
  return indexes.some((index) => canonicalIndex(index) === expectedCanonical);
}

function expectCompositeIndex(indexes: CompositeIndex[], expected: CompositeIndex): void {
  expect(
    hasExactCompositeIndex(indexes, expected),
    `Missing Firestore composite index: ${canonicalIndex(expected)}`
  ).toBe(true);
}

const occupancyDaysIndex: CompositeIndex = {
  collectionGroup: 'days',
  queryScope: 'COLLECTION_GROUP',
  fields: [
    { fieldPath: 'actualInstructorIds', arrayConfig: 'CONTAINS' },
    { fieldPath: 'interval.startsAt.seconds', order: 'ASCENDING' },
  ],
};

const assignmentDaysIndex: CompositeIndex = {
  collectionGroup: 'days',
  queryScope: 'COLLECTION_GROUP',
  fields: [
    { fieldPath: 'actualInstructorIds', arrayConfig: 'CONTAINS' },
    { fieldPath: 'interval.startsAt.seconds', order: 'ASCENDING' },
    { fieldPath: 'interval.startsAt.nanoseconds', order: 'ASCENDING' },
  ],
};

const criticalIndexContracts: Array<{ name: string; index: CompositeIndex }> = [
  {
    name: 'admin current lessons without a scan of the history',
    index: {
      collectionGroup: 'bookings',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'lifecycle.status', order: 'ASCENDING' },
        { fieldPath: 'updatedAt.seconds', order: 'DESCENDING' },
        { fieldPath: 'updatedAt.nanoseconds', order: 'DESCENDING' },
        { fieldPath: 'bookingId', order: 'ASCENDING' },
        { fieldPath: 'occurrence.interval.endsAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'participant progress history numeric revision pagination',
    index: {
      collectionGroup: 'participant_progress_events',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'participantId', order: 'ASCENDING' },
        { fieldPath: 'revision', order: 'DESCENDING' },
        { fieldPath: '__name__', order: 'DESCENDING' },
      ],
    },
  },
  {
    name: 'instructor occupancy course days',
    index: occupancyDaysIndex,
  },
  {
    name: 'instructor course assignment day discovery pagination',
    index: assignmentDaysIndex,
  },
  {
    name: 'instructor course assignment roster discovery',
    index: {
      collectionGroup: 'courses',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'instructorRosterIds', arrayConfig: 'CONTAINS' },
        { fieldPath: 'lifecycle', order: 'ASCENDING' },
        { fieldPath: 'title', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'instructor booking occupancy',
    index: {
      collectionGroup: 'bookings',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'occurrence.instructorId', order: 'ASCENDING' },
        { fieldPath: 'occurrence.interval.startsAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox due retries',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'deliverySemantics', order: 'ASCENDING' },
        { fieldPath: 'delivery.nextAttemptAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox pending by creation',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'deliverySemantics', order: 'ASCENDING' },
        { fieldPath: 'createdAt.seconds', order: 'DESCENDING' },
        { fieldPath: 'createdAt.nanoseconds', order: 'DESCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox stale leases',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'deliverySemantics', order: 'ASCENDING' },
        { fieldPath: 'delivery.leaseExpiresAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox non-email due retries',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'deliverySemantics', order: 'ASCENDING' },
        { fieldPath: 'channel', order: 'ASCENDING' },
        { fieldPath: 'delivery.nextAttemptAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox non-email pending by creation',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'deliverySemantics', order: 'ASCENDING' },
        { fieldPath: 'channel', order: 'ASCENDING' },
        { fieldPath: 'createdAt.seconds', order: 'DESCENDING' },
        { fieldPath: 'createdAt.nanoseconds', order: 'DESCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox non-email stale leases',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'deliverySemantics', order: 'ASCENDING' },
        { fieldPath: 'channel', order: 'ASCENDING' },
        { fieldPath: 'delivery.leaseExpiresAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox delivered retention',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'delivery.deliveredAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox dead letter retention',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'delivery.deadLetteredAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
  {
    name: 'domain outbox dead letter visibility',
    index: {
      collectionGroup: 'domain_outbox',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'delivery.status', order: 'ASCENDING' },
        { fieldPath: 'delivery.deadLetteredAt.seconds', order: 'DESCENDING' },
      ],
    },
  },
  {
    name: 'instructor administrative availability blocks',
    index: {
      collectionGroup: 'administrative_availability_blocks',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'instructorId', order: 'ASCENDING' },
        { fieldPath: 'interval.startsAt.seconds', order: 'ASCENDING' },
      ],
    },
  },
];

// CA-ARCH-01 A6: the only runtime queries that still filter by `dataScope`.
const dataScopeIndexContracts: CompositeIndex[] = [
  // participantProgressReadModels.ts: pending level requests
  ['participant_progress', 'dataScope', 'levelState.request.status', '__name__'],
  // readModelRequestContext.ts: TEST attendance subtracted from the course count
  ['attendance', 'subject.courseId', 'dataScope'],
  // adminCourseReadModels.ts: TEST enrollments subtracted from the course counts
  ['course_enrollments', 'courseId', 'dataScope'],
  ['course_enrollments', 'courseId', 'dataScope', 'lifecycle.status'],
].map(([collectionGroup, ...fields]) => ({
  collectionGroup,
  queryScope: 'COLLECTION',
  fields: fields.map((fieldPath) => ({ fieldPath, order: 'ASCENDING' })),
}));

describe('Firestore scope index contracts', () => {
  const uses = (index: CompositeIndex, field: string) =>
    index.fields.some(({ fieldPath }) => fieldPath === field);

  it('keeps exactly the indexes of the live dataScope queries', () => {
    const actual = firestoreIndexes.indexes.filter((index) => uses(index, 'dataScope'));
    expect(actual.map(canonicalIndex).sort()).toEqual(
      dataScopeIndexContracts.map(canonicalIndex).sort()
    );
  });

  it('has no testSessionId index: LIVE documents lack the field and never enter one', () => {
    expect(firestoreIndexes.indexes.filter((index) => uses(index, 'testSessionId'))).toEqual([]);
  });
});

describe('Firestore composite index contracts', () => {
  it.each(criticalIndexContracts)('includes $name', ({ index }) => {
    expectCompositeIndex(firestoreIndexes.indexes, index);
  });

  it('does not treat the 3-field days index as satisfying the 2-field occupancy contract', () => {
    expect(hasExactCompositeIndex([assignmentDaysIndex], occupancyDaysIndex)).toBe(false);
    expect(hasExactCompositeIndex([assignmentDaysIndex], assignmentDaysIndex)).toBe(true);
    expect(() => expectCompositeIndex([assignmentDaysIndex], occupancyDaysIndex)).toThrow();
  });
});

describe('Firestore single-field index contracts', () => {
  it('enables error log TTL and preserves existing retention policies', () => {
    for (const collectionGroup of [
      'error_logs',
      'security_request_limits',
      'guest_reservation_admission',
    ]) {
      expect(firestoreIndexes.fieldOverrides).toContainEqual({
        collectionGroup,
        fieldPath: 'deleteAt',
        ttl: true,
        indexes: [],
      });
    }
  });
  it('supports participant course-day occupancy without removing collection-group ordering', () => {
    const overrides = firestoreIndexes.fieldOverrides.filter(
      (override) =>
        override.collectionGroup === 'days' && override.fieldPath === 'interval.startsAt.seconds'
    );

    expect(overrides).toHaveLength(1);
    expect(overrides[0].indexes).toEqual(
      expect.arrayContaining([
        { order: 'ASCENDING', queryScope: 'COLLECTION' },
        { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
      ])
    );
  });
});

describe('Guest confirmation incremental work index contracts', () => {
  it('supports bounded due work and stable guest recovery pagination', () => {
    expectCompositeIndex(firestoreIndexes.indexes, {
      collectionGroup: 'guest_confirmation_reconciliation_work',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: 'nextAttemptAtMs', order: 'ASCENDING' },
      ],
    });
    for (const collectionGroup of ['bookings', 'course_enrollments']) {
      // The automatic ascending origin index already sorts ties by document ID.
      // Guard against exemptions on the field, its parent map, or the collection.
      expect(
        firestoreIndexes.fieldOverrides.filter(
          (override) =>
            override.collectionGroup === collectionGroup &&
            ['*', 'attribution', 'attribution.bookingOrigin'].includes(override.fieldPath)
        )
      ).toEqual([]);
    }
  });
});
