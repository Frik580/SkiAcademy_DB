import {
  LIVE_CANONICAL_READ_SCOPE,
  PUBLIC_HOME_COURSE_LIMIT,
  PUBLIC_HOME_INSTRUCTOR_LIMIT,
  PUBLIC_HOME_PATH,
  PublicHomeCourseDetailsSchema,
  PublicHomeCourseSchema,
  PublicHomeInstructorSchema,
  canonicalDeterministicHash,
  canonicalJsonStringify,
  publicHomeCourseDetailsPath,
  toPublicMediaUrl,
  type BookingInstructorCatalogueItem,
  type CanonicalTimestamp,
  type Course,
  type CourseCatalogContent,
  type CourseDay,
  type InstructorRatingSummary,
  type PublicHomeCourse,
  type PublicHomeCourseDetails,
  type PublicHomeInstructor,
} from '@ski-academy/shared-domain';
import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import { courseDaysCollectionPath } from '../courses/courseStore';
import {
  CATALOG_COURSE_DAYS_READ_LIMIT,
  operationalCatalogDays,
  visibleCatalogContent,
  visibleCatalogCourse,
} from '../readModels/courseCatalogReadModels';
import {
  bookingInstructorMatchesCatalogueScope,
  toBookingInstructorCatalogueItem,
} from '../readModels/bookingInstructorCatalogueReadModels';
import { parseIfVisibleInReadScope } from '../readModels/readModelScope';
import { parseInstructorRatingSummary } from '../reviews/instructorReviewStore';
import {
  PUBLIC_HOME_DETAILS_LIMIT_BYTES,
  PUBLIC_HOME_LIMIT_BYTES,
  PUBLIC_HOME_WARNING_BYTES,
  firestoreDocumentBytes,
} from './publicHomeSize';

/** Sources are scanned whole, legacy documents may lack the fields a filter would need. */
export const PUBLIC_HOME_SOURCE_LIMIT = 500;

export type PublicHomeExclusion =
  | 'not_public'
  | 'no_public_content'
  | 'incomplete_schedule'
  | 'invalid_item'
  | 'details_too_large'
  | 'media_dropped';

export type PublicHomeLimit = 'source_count' | 'course_count' | 'instructor_count' | 'home_size';

type DetailsContent = Omit<PublicHomeCourseDetails, 'schemaVersion' | 'revision' | 'updatedAt'>;

export interface PublicHomeCandidate {
  readonly sourceReadTime: CanonicalTimestamp;
  readonly courses: readonly PublicHomeCourse[];
  readonly instructors: readonly PublicHomeInstructor[];
  readonly details: ReadonlyMap<string, DetailsContent>;
  readonly homeFingerprint: string;
  readonly detailsFingerprints: Readonly<Record<string, string>>;
  readonly homeBytes: number;
  readonly maxDetailsBytes: number;
  readonly sourceDocuments: { readonly courses: number; readonly instructors: number };
  readonly excluded: readonly { readonly path: string; readonly reason: PublicHomeExclusion }[];
  /** A reached limit means the projection must not be published at all. */
  readonly limit?: PublicHomeLimit;
  readonly nearLimit: boolean;
}

export function publicHomeFingerprint(value: unknown): string {
  return canonicalDeterministicHash(['public_home:v1', canonicalJsonStringify(value)]);
}

/** Service fields of the largest possible size, used to measure before a revision is known. */
const SERVICE_FIELDS = {
  schemaVersion: 1,
  revision: 1,
  updatedAt: { seconds: 1, nanoseconds: 1 },
};

/** Content alone: the service fields change on every publish and are not compared. */
export function withoutServiceFields<T extends typeof SERVICE_FIELDS>(
  document: T
): Omit<T, keyof typeof SERVICE_FIELDS> {
  const content: Partial<T> = { ...document };
  delete content.schemaVersion;
  delete content.revision;
  delete content.updatedAt;
  return content as Omit<T, keyof typeof SERVICE_FIELDS>;
}

/** Drops undefined values and empty strings: the contract has no blank optional text. */
function present<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined && item !== '')
  ) as Partial<T>;
}

/** A badge is a short text or an image link. Only a public link may leave as a link. */
function publicBadge(value: string | undefined): string | undefined {
  if (!value || !/^(https?:|data:|blob:|\/)/i.test(value)) return value;
  return toPublicMediaUrl(value);
}

function projectCourse(
  course: Course,
  content: CourseCatalogContent,
  days: readonly CourseDay[]
): { card: PublicHomeCourse; details: DetailsContent; droppedMedia: boolean } | undefined {
  const firstDay = days[0]!;
  const lastDay = days[days.length - 1]!;
  const bgImageUrl = toPublicMediaUrl(content.bgImageUrl);
  const videoUrl = toPublicMediaUrl(content.videoUrl);
  const badge = publicBadge(content.badge);
  const badgeRu = publicBadge(content.badgeRu);
  const galleryPhotos = content.galleryPhotos?.flatMap((url) => toPublicMediaUrl(url) ?? []);
  const hasShortDescription = Boolean(content.shortDescription || content.shortDescriptionRu);
  const card = PublicHomeCourseSchema.safeParse({
    ...present({
      titleRu: content.titleRu,
      shortDescription: content.shortDescription,
      shortDescriptionRu: content.shortDescriptionRu,
      description: hasShortDescription ? undefined : content.description,
      level: content.level,
      levelLabel: content.levelLabel,
      discipline: content.discipline,
      badge,
      badgeRu,
      bgImageUrl,
      order: content.order,
    }),
    courseId: course.courseId,
    courseRevision: course.revision,
    title: course.title,
    duration: content.duration,
    dates: content.dates,
    priceKzt: course.price,
    totalSeats: course.capacity.totalSeats,
    availableSeats: course.capacity.availableSeats,
    startAt: course.startAt,
    finalCourseDayEndsAt: course.scheduleProjection.finalCourseDayEndsAt,
    courseDayCount: course.scheduleProjection.courseDayCount,
    firstDay: {
      interval: { startsAt: firstDay.interval.startsAt, endsAt: firstDay.interval.endsAt },
      timeZone: firstDay.timeZone,
    },
    lastDayTimeZone: lastDay.timeZone,
  });
  const programDay = ({ day, title, desc }: { day: string; title: string; desc: string }) => ({
    day,
    title,
    desc,
  });
  const question = ({ q, a }: { q: string; a: string }) => ({ q, a });
  const details = PublicHomeCourseDetailsSchema.safeParse({
    ...SERVICE_FIELDS,
    ...present({
      detailedDescription: content.detailedDescription,
      detailedDescriptionRu: content.detailedDescriptionRu,
      benefits: content.benefits,
      benefitsRu: content.benefitsRu,
      program: content.program?.map(programDay),
      programRu: content.programRu?.map(programDay),
      faq: content.faq?.map(question),
      faqRu: content.faqRu?.map(question),
      galleryPhotos,
      videoUrl,
    }),
    courseId: course.courseId,
    courseRevision: course.revision,
    description: content.description,
    days: days.map((day) => ({
      dayOrder: day.dayOrder,
      interval: { startsAt: day.interval.startsAt, endsAt: day.interval.endsAt },
      timeZone: day.timeZone,
    })),
  });
  if (!card.success || !details.success) return undefined;
  return {
    card: card.data,
    details: withoutServiceFields(details.data),
    droppedMedia:
      !bgImageUrl ||
      Boolean(content.videoUrl && !videoUrl) ||
      Boolean(content.badge && !badge) ||
      Boolean(content.badgeRu && !badgeRu) ||
      (galleryPhotos?.length ?? 0) !== (content.galleryPhotos?.length ?? 0),
  };
}

function projectInstructor(
  item: BookingInstructorCatalogueItem,
  rating: InstructorRatingSummary | undefined
): { card: PublicHomeInstructor; droppedMedia: boolean } | undefined {
  const avatarUrl = toPublicMediaUrl(item.avatarUrl);
  const parsed = PublicHomeInstructorSchema.safeParse({
    ...present({
      specialty: item.specialty,
      languages: item.languages,
      experienceYears: item.experienceYears,
      bio: item.bio,
      bioRu: item.bioRu,
      bioEn: item.bioEn,
      avatarUrl,
      pricePerHourKzt: item.pricePerHourKZT,
      publicPhoneNumber: item.publicPhoneNumber,
      ratingCounts: rating?.reviewsCount ? rating.ratingCounts : undefined,
    }),
    instructorId: item.instructorId,
    name: item.name,
    isAvailable: item.isAvailable,
    rating: rating?.rating ?? null,
    reviewsCount: rating?.reviewsCount ?? 0,
  });
  return parsed.success
    ? { card: parsed.data, droppedMedia: Boolean(item.avatarUrl && !avatarUrl) }
    : undefined;
}

/**
 * Reads every source at one Firestore snapshot. A read-only transaction takes no
 * locks, so canonical commands are never blocked by a rebuild.
 */
export async function buildPublicHomeCandidate(firestore: Firestore): Promise<PublicHomeCandidate> {
  const scope = LIVE_CANONICAL_READ_SCOPE;
  return firestore.runTransaction(
    async (tx) => {
      const excluded: { path: string; reason: PublicHomeExclusion }[] = [];
      const getAll = (paths: readonly string[]): Promise<DocumentSnapshot[]> =>
        paths.length ? tx.getAll(...paths.map((path) => firestore.doc(path))) : Promise.resolve([]);
      const [courseDocs, instructorDocs] = await Promise.all([
        tx.get(firestore.collection('courses').limit(PUBLIC_HOME_SOURCE_LIMIT + 1)),
        tx.get(firestore.collection('instructors').limit(PUBLIC_HOME_SOURCE_LIMIT + 1)),
      ]);
      let limit: PublicHomeLimit | undefined =
        courseDocs.size > PUBLIC_HOME_SOURCE_LIMIT || instructorDocs.size > PUBLIC_HOME_SOURCE_LIMIT
          ? 'source_count'
          : undefined;

      const visibleCourses = courseDocs.docs.flatMap((doc) => {
        const course = visibleCatalogCourse(doc, scope);
        if (!course) excluded.push({ path: doc.ref.path, reason: 'not_public' });
        return course ? [course] : [];
      });
      const visibleInstructors = instructorDocs.docs.flatMap((doc) => {
        const data = doc.data();
        const item =
          doc.id !== 'school_global_stats' && bookingInstructorMatchesCatalogueScope(scope, data)
            ? toBookingInstructorCatalogueItem(doc.id, data)
            : undefined;
        if (!item) excluded.push({ path: doc.ref.path, reason: 'not_public' });
        return item ? [item] : [];
      });
      const [contentDocs, ratingDocs] = await Promise.all([
        getAll(visibleCourses.map((course) => `course_catalog_content/${course.courseId}`)),
        getAll(
          visibleInstructors.map((item) => `instructor_rating_summaries/${item.instructorId}`)
        ),
      ]);
      const withContent = visibleCourses.flatMap((course, index) => {
        const content = visibleCatalogContent(contentDocs[index]?.data(), course.courseId, scope);
        if (!content) {
          excluded.push({ path: `courses/${course.courseId}`, reason: 'no_public_content' });
        }
        return content ? [{ course, content }] : [];
      });
      const dayDocs = await Promise.all(
        withContent.map(({ course }) =>
          tx.get(
            firestore
              .collection(courseDaysCollectionPath(course.courseId))
              .limit(CATALOG_COURSE_DAYS_READ_LIMIT)
          )
        )
      );

      const courses: PublicHomeCourse[] = [];
      const details = new Map<string, DetailsContent>();
      let maxDetailsBytes = 0;
      withContent.forEach(({ course, content }, index) => {
        const path = `courses/${course.courseId}`;
        const days = operationalCatalogDays(course, dayDocs[index]!.docs, scope);
        if (!days?.length) {
          excluded.push({ path, reason: 'incomplete_schedule' });
          return;
        }
        const projected = projectCourse(course, content, days);
        if (!projected) {
          excluded.push({ path, reason: 'invalid_item' });
          return;
        }
        courses.push(projected.card);
        if (projected.droppedMedia) excluded.push({ path, reason: 'media_dropped' });
        const bytes = firestoreDocumentBytes(publicHomeCourseDetailsPath(course.courseId), {
          ...SERVICE_FIELDS,
          ...projected.details,
        });
        maxDetailsBytes = Math.max(maxDetailsBytes, bytes);
        // The card stays public. The client then reads details through the callable.
        if (bytes > PUBLIC_HOME_DETAILS_LIMIT_BYTES) {
          excluded.push({ path, reason: 'details_too_large' });
        } else {
          details.set(course.courseId, projected.details);
        }
      });

      const instructors = visibleInstructors.flatMap((item, index) => {
        const path = `instructors/${item.instructorId}`;
        const rating = parseIfVisibleInReadScope(
          ratingDocs[index]?.data(),
          parseInstructorRatingSummary,
          scope
        );
        const projected = projectInstructor(
          item,
          rating?.instructorId === item.instructorId ? rating : undefined
        );
        if (!projected) {
          excluded.push({ path, reason: 'invalid_item' });
          return [];
        }
        if (projected.droppedMedia) excluded.push({ path, reason: 'media_dropped' });
        return [projected.card];
      });

      const homeBytes = firestoreDocumentBytes(PUBLIC_HOME_PATH, {
        ...SERVICE_FIELDS,
        courses,
        instructors,
      });
      limit ??=
        courses.length > PUBLIC_HOME_COURSE_LIMIT
          ? 'course_count'
          : instructors.length > PUBLIC_HOME_INSTRUCTOR_LIMIT
            ? 'instructor_count'
            : homeBytes > PUBLIC_HOME_LIMIT_BYTES
              ? 'home_size'
              : undefined;
      // Every read of this transaction shares one read time.
      const { seconds, nanoseconds } = courseDocs.readTime;
      return {
        sourceReadTime: { seconds, nanoseconds },
        courses,
        instructors,
        details,
        homeFingerprint: publicHomeFingerprint({ courses, instructors }),
        detailsFingerprints: Object.fromEntries(
          [...details].map(([courseId, content]) => [courseId, publicHomeFingerprint(content)])
        ),
        homeBytes,
        maxDetailsBytes,
        sourceDocuments: { courses: courseDocs.size, instructors: instructorDocs.size },
        excluded,
        ...(limit ? { limit } : {}),
        nearLimit:
          homeBytes > PUBLIC_HOME_WARNING_BYTES ||
          courseDocs.size > PUBLIC_HOME_SOURCE_LIMIT * 0.8 ||
          instructorDocs.size > PUBLIC_HOME_SOURCE_LIMIT * 0.8 ||
          courses.length > PUBLIC_HOME_COURSE_LIMIT * 0.8 ||
          instructors.length > PUBLIC_HOME_INSTRUCTOR_LIMIT * 0.8,
      };
    },
    { readOnly: true }
  );
}
