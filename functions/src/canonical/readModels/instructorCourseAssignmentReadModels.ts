import {
  compareCanonicalTimestamps,
  compareInstructorCourseAssignmentSortKeys,
  decodeInstructorCourseAssignmentReadModelCursor,
  encodeInstructorCourseAssignmentReadModelCursor,
  instructorCourseAssignmentDayDocumentPath,
  parseInstructorCourseAssignmentDayDocumentPath,
  INSTRUCTOR_COURSE_ASSIGNMENT_DISCOVERY_SCAN_CEILING,
  INSTRUCTOR_COURSE_ASSIGNMENT_READ_MODEL_PAGE_SIZE_DEFAULT,
  INSTRUCTOR_COURSE_ASSIGNMENT_READ_MODEL_PAGE_SIZE_MAX,
  legacyCourseDocumentFailsCanonicalParse,
  QueryInstructorCourseAssignmentReadModelsResultSchema,
  resolveInstructorCourseAssignmentProjection,
  type InstructorCourseAssignmentReadModel,
  type InstructorCourseAssignmentReadModelCursor,
  LIVE_CANONICAL_EXECUTION_SCOPE,
  type InstructorId,
  type Course,
  type CourseDayId,
  type CourseId,
  type QueryInstructorCourseAssignmentReadModelsInput,
  type QueryInstructorCourseAssignmentReadModelsResult,
} from '@ski-academy/shared-domain';
import {
  FieldPath,
  Timestamp,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  parseCourse,
  parseCourseDay,
  parseCourseDays,
} from '../courses/courseStore';
import { buildCourseScheduleProjectionReadModel } from './courseDayScheduleProjectionSupport';
import {
  createReadModelRequestContext,
  type ReadModelRequestContext,
} from './readModelRequestContext';
import { parseIfLive } from './readModelScope';

function createInitialDiscoveryCursor(
  instructorId: InstructorId
): InstructorCourseAssignmentReadModelCursor {
  return {
    instructorId,
    readScope: LIVE_CANONICAL_EXECUTION_SCOPE,
    roster: { exhausted: false },
    days: { exhausted: false },
  };
}

async function buildInstructorCourseAssignmentReadModel(
  instructorId: InstructorId,
  courseId: CourseId,
  readContext: ReadModelRequestContext
): Promise<InstructorCourseAssignmentReadModel | undefined> {
  const courseSnap = await readContext.course(courseId);
  if (
    legacyCourseDocumentFailsCanonicalParse(courseSnap.data() as Record<string, unknown> | undefined)
  ) {
    return undefined;
  }
  const course = parseCourse(courseSnap.data() as Record<string, unknown> | undefined);
  if (!course) {
    return undefined;
  }

  const courseDays = parseCourseDays(
    (await readContext.courseDays(course.courseId)).docs.map((doc) => ({
      data: doc.data() as Record<string, unknown>,
    }))
  );
  const assignment = resolveInstructorCourseAssignmentProjection({
    instructorId,
    course,
    courseDays,
  });
  if (!assignment.allowed) {
    return undefined;
  }

  return {
    courseId: course.courseId,
    revision: course.revision,
    title: course.title,
    courseSchedule: buildCourseScheduleProjectionReadModel(course, courseDays),
    assignedCourseDayIds: [...assignment.assignedCourseDayIds],
    updatedAt: course.updatedAt,
  };
}

function dayBoundaryFromDocument(
  document: QueryDocumentSnapshot
): InstructorCourseAssignmentReadModelCursor['days'] | undefined {
  const seconds = readOrderNumber(document, 'interval.startsAt.seconds');
  const nanoseconds = readOrderNumber(document, 'interval.startsAt.nanoseconds');
  const identity = parseInstructorCourseAssignmentDayDocumentPath(document.ref.path);
  if (
    seconds === undefined ||
    nanoseconds === undefined ||
    seconds < 0 ||
    nanoseconds < 0 ||
    nanoseconds > 999_999_999 ||
    !identity
  ) {
    return undefined;
  }
  return {
    exhausted: false,
    startsAtSeconds: seconds,
    startsAtNanoseconds: nanoseconds,
    documentPath: instructorCourseAssignmentDayDocumentPath(identity.courseId, identity.courseDayId),
  };
}

function readOrderNumber(
  document: QueryDocumentSnapshot,
  field: string
): number | undefined {
  const direct = document.get(field);
  if (typeof direct === 'number' && Number.isInteger(direct)) {
    return direct;
  }
  let current: unknown = document.data();
  for (const key of field.split('.')) {
    if (!current || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'number' && Number.isInteger(current) ? current : undefined;
}

/**
 * Hands out documents one by one but reads them in pages. The streams keep
 * their cursor and scan count per consumed document, so paging, the scan
 * ceiling and `hasMore` do not depend on the page size.
 */
class DocumentPages {
  private queue: QueryDocumentSnapshot[] = [];
  private lastPageRead = false;

  constructor(private readonly pageSize: number) {}

  /** `query` must start right after the last consumed document. */
  async next(
    query: () => Query,
    onPage: (documents: readonly QueryDocumentSnapshot[]) => Promise<void>
  ): Promise<QueryDocumentSnapshot | undefined> {
    if (this.queue.length === 0 && !this.lastPageRead) {
      this.queue = (await query().limit(this.pageSize).get()).docs;
      this.lastPageRead = this.queue.length < this.pageSize;
      await onPage(this.queue);
    }
    return this.queue.shift();
  }
}

/**
 * Each Course is given by one stream only, so nothing has to be remembered
 * between pages: the roster stream gives the Courses its query finds, the day
 * stream gives the rest. This is the condition of the roster query, so it looks
 * at the stored fields: a Course stored without `lifecycle` is parsed as active,
 * but the query does not find it.
 */
function isGivenByRosterStream(
  stored: Record<string, unknown> | undefined,
  instructorId: InstructorId
): boolean {
  return (
    stored?.lifecycle === 'active' &&
    Array.isArray(stored.instructorRosterIds) &&
    stored.instructorRosterIds.includes(instructorId)
  );
}

/** A Course of the day stream: not archived and not given by the roster stream. */
function parseDayStreamCourse(
  stored: Record<string, unknown> | undefined,
  instructorId: InstructorId
): Course | undefined {
  const course = parseCourse(stored);
  return course && course.lifecycle !== 'archived' && !isGivenByRosterStream(stored, instructorId)
    ? course
    : undefined;
}

/**
 * Path of the first CourseDay document of the instructor in the order of the day
 * stream. Only the documents that this stream finds count: stored under their own
 * Course and with `startsAt` as a map, not as a native Timestamp.
 */
async function firstAssignedCourseDayPath(
  readContext: ReadModelRequestContext,
  courseId: CourseId,
  instructorId: InstructorId
): Promise<string | undefined> {
  const [first] = (await readContext.courseDays(courseId)).docs
    .flatMap((document) => {
      const stored = document.data() as Record<string, unknown>;
      const day = parseCourseDay(stored);
      const interval = stored.interval as { startsAt?: unknown } | undefined;
      return day &&
        day.courseId === courseId &&
        day.actualInstructorIds.includes(instructorId) &&
        !(interval?.startsAt instanceof Timestamp)
        ? [{ id: document.id as CourseDayId, startsAt: day.interval.startsAt }]
        : [];
    })
    .sort(
      (left, right) =>
        compareCanonicalTimestamps(left.startsAt, right.startsAt) || (left.id < right.id ? -1 : 1)
    );
  return first && instructorCourseAssignmentDayDocumentPath(courseId, first.id);
}

class RosterDiscoveryStream {
  private scans = 0;
  private readonly pages: DocumentPages;

  constructor(
    private readonly firestore: Firestore,
    private readonly instructorId: InstructorId,
    private readonly readContext: ReadModelRequestContext,
    private committed: InstructorCourseAssignmentReadModelCursor['roster'],
    pageSize: number
  ) {
    this.pages = new DocumentPages(pageSize);
  }

  get exhausted(): boolean {
    return this.committed.exhausted;
  }

  get scanCount(): number {
    return this.scans;
  }

  snapshotState(): InstructorCourseAssignmentReadModelCursor['roster'] {
    return this.committed;
  }

  /** The next Course of this stream; the cursor then stands right after it. */
  async next(): Promise<CourseId | undefined> {
    while (!this.committed.exhausted) {
      if (this.scans >= INSTRUCTOR_COURSE_ASSIGNMENT_DISCOVERY_SCAN_CEILING) {
        return undefined;
      }
      let query: Query = this.firestore
        .collection('courses')
        .where('instructorRosterIds', 'array-contains', this.instructorId)
        .where('lifecycle', '==', 'active')
        .orderBy('title', 'asc')
        .orderBy(FieldPath.documentId(), 'asc');
      if (this.committed.title !== undefined && this.committed.documentId !== undefined) {
        query = query.startAfter(this.committed.title, this.committed.documentId);
      }
      const document = await this.pages.next(
        () => query,
        async (documents) => {
          // Everything the items need, before they are built one by one in order.
          const courseIds = documents.map((item) => item.id as CourseId);
          await Promise.all([
            this.readContext.loadCourses(courseIds),
            ...courseIds.map((courseId) => this.readContext.courseDays(courseId)),
          ]);
        }
      );
      if (!document) {
        this.committed = { exhausted: true };
        return undefined;
      }
      this.scans += 1;
      const boundary: InstructorCourseAssignmentReadModelCursor['roster'] = {
        exhausted: false,
        title: String(document.get('title')),
        documentId: document.id as CourseId,
      };
      this.committed = boundary;
      if (legacyCourseDocumentFailsCanonicalParse(document.data() as Record<string, unknown>)) {
        continue;
      }
      const course = parseIfLive(document.data(), parseCourse);
      if (!course || course.lifecycle !== 'active') {
        continue;
      }
      return course.courseId;
    }
    return undefined;
  }
}

/** A Course gives one item but has several CourseDays, so more of them are read at once. */
const COURSE_DAYS_PER_ITEM = 2;

class DayDiscoveryStream {
  private scans = 0;
  private readonly pages: DocumentPages;

  constructor(
    private readonly firestore: Firestore,
    private readonly instructorId: InstructorId,
    private readonly readContext: ReadModelRequestContext,
    private committed: InstructorCourseAssignmentReadModelCursor['days'],
    pageSize: number
  ) {
    this.pages = new DocumentPages(pageSize * COURSE_DAYS_PER_ITEM);
  }

  get exhausted(): boolean {
    return this.committed.exhausted;
  }

  get scanCount(): number {
    return this.scans;
  }

  snapshotState(): InstructorCourseAssignmentReadModelCursor['days'] {
    return this.committed;
  }

  /** The next Course of this stream; the cursor then stands right after it. */
  async next(): Promise<CourseId | undefined> {
    while (!this.committed.exhausted) {
      if (this.scans >= INSTRUCTOR_COURSE_ASSIGNMENT_DISCOVERY_SCAN_CEILING) {
        return undefined;
      }
      let query: Query = this.firestore
        .collectionGroup('days')
        .where('actualInstructorIds', 'array-contains', this.instructorId)
        .orderBy('interval.startsAt.seconds', 'asc')
        .orderBy('interval.startsAt.nanoseconds', 'asc')
        .orderBy(FieldPath.documentId(), 'asc');
      if (
        this.committed.startsAtSeconds !== undefined &&
        this.committed.startsAtNanoseconds !== undefined &&
        this.committed.documentPath !== undefined
      ) {
        const identity = parseInstructorCourseAssignmentDayDocumentPath(this.committed.documentPath);
        if (!identity) {
          throw new Error('invalid_cursor');
        }
        query = query.startAfter(
          this.committed.startsAtSeconds,
          this.committed.startsAtNanoseconds,
          this.firestore.doc(
            instructorCourseAssignmentDayDocumentPath(identity.courseId, identity.courseDayId)
          )
        );
      }
      const document = await this.pages.next(
        () => query,
        async (documents) => {
          const courseIds = documents.flatMap((item) => {
            const day = parseIfLive(item.data() as Record<string, unknown>, parseCourseDay);
            return day ? [day.courseId] : [];
          });
          const courses = (await this.readContext.loadCourses(courseIds)).flatMap((snapshot) => {
            const course = parseDayStreamCourse(snapshot.data(), this.instructorId);
            return course ? [course] : [];
          });
          await Promise.all(courses.map((course) => this.readContext.courseDays(course.courseId)));
        }
      );
      if (!document) {
        this.committed = { exhausted: true };
        return undefined;
      }
      this.scans += 1;
      const boundary = dayBoundaryFromDocument(document);
      if (!boundary) {
        this.committed = { exhausted: true };
        return undefined;
      }
      this.committed = boundary;
      const courseDay = parseIfLive(document.data() as Record<string, unknown>, parseCourseDay);
      if (!courseDay) {
        continue;
      }
      const courseSnap = await this.readContext.course(courseDay.courseId);
      if (
        legacyCourseDocumentFailsCanonicalParse(
          courseSnap.data() as Record<string, unknown> | undefined
        )
      ) {
        continue;
      }
      const course = parseDayStreamCourse(courseSnap.data(), this.instructorId);
      if (
        !course ||
        boundary.documentPath !==
          (await firstAssignedCourseDayPath(this.readContext, course.courseId, this.instructorId))
      ) {
        continue;
      }
      return course.courseId;
    }
    return undefined;
  }
}

export async function queryInstructorCourseAssignmentReadModels(
  firestore: Firestore,
  input: QueryInstructorCourseAssignmentReadModelsInput,
  options: {
    readonly instructorId?: InstructorId;
    readonly readContext?: ReadModelRequestContext;
  } = {}
): Promise<QueryInstructorCourseAssignmentReadModelsResult> {
  const instructorId = options.instructorId;
  if (!instructorId) {
    return QueryInstructorCourseAssignmentReadModelsResultSchema.parse({
      scope: input.scope,
      items: [],
      hasMore: false,
    });
  }
  const readContext = options.readContext ?? createReadModelRequestContext(firestore);

  const pageSize = Math.min(
    input.pageSize ?? INSTRUCTOR_COURSE_ASSIGNMENT_READ_MODEL_PAGE_SIZE_DEFAULT,
    INSTRUCTOR_COURSE_ASSIGNMENT_READ_MODEL_PAGE_SIZE_MAX
  );

  let discoveryCursor = createInitialDiscoveryCursor(instructorId);
  if (input.cursor) {
    const decoded = decodeInstructorCourseAssignmentReadModelCursor(input.cursor);
    if (!decoded || decoded.instructorId !== instructorId) {
      throw new Error('invalid_cursor');
    }
    discoveryCursor = decoded;
  }

  const rosterStream = new RosterDiscoveryStream(
    firestore,
    instructorId,
    readContext,
    discoveryCursor.roster,
    pageSize
  );
  const dayStream = new DayDiscoveryStream(
    firestore,
    instructorId,
    readContext,
    discoveryCursor.days,
    pageSize
  );

  // One stream after the other: a long history of CourseDays must not use up the
  // scan ceiling of a page before the Courses of the roster are given.
  const items: InstructorCourseAssignmentReadModel[] = [];
  for (const stream of [rosterStream, dayStream]) {
    while (items.length < pageSize) {
      const courseId = await stream.next();
      if (!courseId) break;
      const item = await buildInstructorCourseAssignmentReadModel(
        instructorId,
        courseId,
        readContext
      );
      if (item) items.push(item);
    }
  }

  const hasMore = !rosterStream.exhausted || !dayStream.exhausted;
  const scanCeilingReached = [rosterStream, dayStream].some(
    (stream) =>
      !stream.exhausted && stream.scanCount >= INSTRUCTOR_COURSE_ASSIGNMENT_DISCOVERY_SCAN_CEILING
  );

  const nextCursorState: InstructorCourseAssignmentReadModelCursor = {
    instructorId,
    readScope: LIVE_CANONICAL_EXECUTION_SCOPE,
    roster: rosterStream.snapshotState(),
    days: dayStream.snapshotState(),
  };

  const nextCursor = hasMore
    ? encodeInstructorCourseAssignmentReadModelCursor(nextCursorState)
    : undefined;
  if (hasMore && input.cursor && nextCursor === input.cursor) {
    throw new Error('cursor_did_not_advance');
  }

  // The streams have different orders, only the page itself can be sorted by title.
  items.sort(compareInstructorCourseAssignmentSortKeys);

  return QueryInstructorCourseAssignmentReadModelsResultSchema.parse({
    scope: input.scope,
    items,
    hasMore,
    ...(nextCursor ? { nextCursor } : {}),
    ...(scanCeilingReached ? { discoveryScanIncomplete: true } : {}),
  });
}

/** @deprecated Use paginated queryInstructorCourseAssignmentReadModels instead. */
export async function discoverInstructorAssignedCourseIds(
  firestore: Firestore,
  instructorId: InstructorId
): Promise<Set<CourseId>> {
  const courseIds = new Set<CourseId>();
  let cursor: string | undefined;
  do {
    const page = await queryInstructorCourseAssignmentReadModels(
      firestore,
      {
        scope: 'instructor_assigned',
        pageSize: INSTRUCTOR_COURSE_ASSIGNMENT_READ_MODEL_PAGE_SIZE_MAX,
        ...(cursor ? { cursor } : {}),
      },
      { instructorId }
    );
    for (const item of page.items) {
      courseIds.add(item.courseId);
    }
    cursor = page.hasMore ? page.nextCursor : undefined;
  } while (cursor);
  return courseIds;
}
