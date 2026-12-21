import { z } from 'zod';
import { CourseIdSchema, InstructorIdSchema } from '../identifiers';
import { InstructorBioTextSchema } from '../instructorSpokenLanguage';
import {
  AggregateRevisionSchema,
  CanonicalTimestampSchema,
  IanaTimeZoneSchema,
  KztMinorUnitsSchema,
  TimeIntervalSchema,
} from '../primitives';

/**
 * CA-PERF-02 public home projection. These documents are readable by any guest,
 * so every field here is an explicit publication decision. Never build them by
 * copying a source document.
 */
export const PUBLIC_HOME_SCHEMA_VERSION = 1;
export const PUBLIC_HOME_PATH = 'public_read_models/home';
export const PUBLIC_HOME_DETAILS_COLLECTION = `${PUBLIC_HOME_PATH}/course_details`;
export const PUBLIC_HOME_STATE_PATH = 'public_read_model_state/home';

export const PUBLIC_HOME_COURSE_LIMIT = 50;
export const PUBLIC_HOME_INSTRUCTOR_LIMIT = 64;

export function publicHomeCourseDetailsPath(courseId: string): string {
  return `${PUBLIC_HOME_DETAILS_COLLECTION}/${courseId}`;
}

const PUBLIC_MEDIA_URL_MAX = 2_000;
const PUBLIC_STORAGE_PREFIXES = ['courses/', 'instructors/', 'participant-avatars/'];
const CREDENTIAL_QUERY_KEYS =
  /^(x-goog-(signature|credential|security-token)|x-amz-(signature|credential|security-token)|signature|sig|googleaccessid|awsaccesskeyid|access_token|auth|key|token)$/i;

/**
 * Media links published to guests: site-relative paths or plain HTTPS URLs.
 * Inline data, protected TEST media and links carrying credentials are dropped.
 * Returns undefined when the link must not be published.
 */
export function toPublicMediaUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > PUBLIC_MEDIA_URL_MAX) return undefined;
  if (/^\/(?![/\\])/.test(trimmed)) return isProtectedMedia(trimmed) ? undefined : trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password || isProtectedMedia(trimmed)) {
    return undefined;
  }
  if (url.hostname === 'firebasestorage.googleapis.com') {
    const path = decoded(/^\/v0\/b\/[^/]+\/o\/(.+)$/.exec(url.pathname)?.[1] ?? '');
    if (!PUBLIC_STORAGE_PREFIXES.some((prefix) => path.startsWith(prefix))) return undefined;
    // These paths are world-readable by Storage Rules, the download token is not needed.
    if (url.searchParams.has('token')) {
      url.searchParams.delete('token');
      return url.toString();
    }
  }
  if ([...url.searchParams.keys()].some((key) => CREDENTIAL_QUERY_KEYS.test(key))) {
    return undefined;
  }
  return trimmed;
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

function isProtectedMedia(value: string): boolean {
  return /(^|[/\s:])(test-actors|test-sessions|kaspi-qr|chat)\//i.test(decoded(value) || value);
}

const PublicMediaUrlSchema = z
  .string()
  .max(PUBLIC_MEDIA_URL_MAX)
  .refine((value) => toPublicMediaUrl(value) === value, 'Not a public media URL');

const text = (max: number) => z.string().trim().min(1).max(max);

/** Card text and numbers of one LIVE, active, visible and fully scheduled course. */
export const PublicHomeCourseSchema = z
  .object({
    courseId: CourseIdSchema,
    courseRevision: AggregateRevisionSchema,
    title: text(200),
    titleRu: text(200).optional(),
    shortDescription: text(2_000).optional(),
    shortDescriptionRu: text(2_000).optional(),
    /** Present only when the card has no short description in either language. */
    description: text(10_000).optional(),
    duration: text(200),
    dates: z.string().trim().max(500),
    level: z.enum(['beginner', 'intermediate', 'advanced', 'expert']).optional(),
    levelLabel: text(200).optional(),
    discipline: z.enum(['ski', 'snowboard']).optional(),
    badge: text(500).optional(),
    badgeRu: text(500).optional(),
    bgImageUrl: PublicMediaUrlSchema.optional(),
    order: z.number().finite().int().min(0).max(10_000).optional(),
    priceKzt: KztMinorUnitsSchema,
    totalSeats: z.number().finite().int().min(1).max(64),
    availableSeats: z.number().finite().int().min(0).max(64),
    startAt: CanonicalTimestampSchema,
    finalCourseDayEndsAt: CanonicalTimestampSchema,
    courseDayCount: z.number().finite().int().min(1).max(64),
    /** The card shows the hours of the first day in the course time zone. */
    firstDay: z.object({ interval: TimeIntervalSchema, timeZone: IanaTimeZoneSchema }).strict(),
    lastDayTimeZone: IanaTimeZoneSchema,
  })
  .strict();

export type PublicHomeCourse = Readonly<z.output<typeof PublicHomeCourseSchema>>;

export const PublicHomeInstructorSchema = z
  .object({
    instructorId: InstructorIdSchema,
    name: text(200),
    specialty: z.enum(['ski', 'snowboard', 'both']).optional(),
    languages: z.array(text(40)).max(12).optional(),
    experienceYears: z.number().int().min(0).max(80).optional(),
    bio: InstructorBioTextSchema.optional(),
    bioRu: InstructorBioTextSchema.optional(),
    bioEn: InstructorBioTextSchema.optional(),
    avatarUrl: PublicMediaUrlSchema.optional(),
    pricePerHourKzt: KztMinorUnitsSchema.optional(),
    /** Public contact from the instructor catalog card. Never an Account contact read. */
    publicPhoneNumber: text(40).optional(),
    isAvailable: z.boolean(),
    rating: z.number().finite().min(1).max(5).nullable(),
    reviewsCount: z.number().finite().int().nonnegative(),
    /** Five counts for the review breakdown; absent without reviews. */
    ratingCounts: z.array(z.number().finite().int().nonnegative()).length(5).optional(),
  })
  .strict();

export type PublicHomeInstructor = Readonly<z.output<typeof PublicHomeInstructorSchema>>;

const serviceFields = {
  schemaVersion: z.literal(PUBLIC_HOME_SCHEMA_VERSION),
  revision: z.number().finite().int().min(1).max(Number.MAX_SAFE_INTEGER),
  updatedAt: CanonicalTimestampSchema,
};

const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

export const PublicHomeSchema = z
  .object({
    ...serviceFields,
    courses: z
      .array(PublicHomeCourseSchema)
      .max(PUBLIC_HOME_COURSE_LIMIT)
      .refine((items) => unique(items.map((item) => item.courseId)), 'Duplicate courseId'),
    instructors: z
      .array(PublicHomeInstructorSchema)
      .max(PUBLIC_HOME_INSTRUCTOR_LIMIT)
      .refine((items) => unique(items.map((item) => item.instructorId)), 'Duplicate instructorId'),
  })
  .strict();

export type PublicHome = Readonly<z.output<typeof PublicHomeSchema>>;

const ProgramSchema = z
  .array(z.object({ day: z.string(), title: z.string(), desc: z.string() }).strict())
  .max(64);
const FaqSchema = z.array(z.object({ q: z.string(), a: z.string() }).strict()).max(32);
const BenefitsSchema = z.array(text(500)).max(32);

export const PublicHomeCourseDetailsSchema = z
  .object({
    ...serviceFields,
    courseId: CourseIdSchema,
    courseRevision: AggregateRevisionSchema,
    description: z.string().trim().max(10_000),
    detailedDescription: text(20_000).optional(),
    detailedDescriptionRu: text(20_000).optional(),
    benefits: BenefitsSchema.optional(),
    benefitsRu: BenefitsSchema.optional(),
    program: ProgramSchema.optional(),
    programRu: ProgramSchema.optional(),
    faq: FaqSchema.optional(),
    faqRu: FaqSchema.optional(),
    galleryPhotos: z.array(PublicMediaUrlSchema).max(32).optional(),
    videoUrl: PublicMediaUrlSchema.optional(),
    days: z
      .array(
        z
          .object({
            dayOrder: z.number().finite().int().min(1).max(64),
            interval: TimeIntervalSchema,
            timeZone: IanaTimeZoneSchema,
          })
          .strict()
      )
      .min(1)
      .max(64),
  })
  .strict();

export type PublicHomeCourseDetails = Readonly<z.output<typeof PublicHomeCourseDetailsSchema>>;
