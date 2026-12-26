import {
  AccountIdSchema,
  BookingIdSchema,
  CourseIdSchema,
  InstructorIdSchema,
  ParticipantIdSchema,
} from './identifiers';
import { isLiveCanonicalRecord } from './canonicalScope';

export type StoragePathErrorCode = 'MALFORMED_STORAGE_SCOPE' | 'MALFORMED_STORAGE_SEGMENT';

export class StoragePathError extends Error {
  constructor(readonly code: StoragePathErrorCode) {
    super(code);
    this.name = 'StoragePathError';
  }
}

const STORAGE_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]{1,200}$/;

function storageSegment(
  schema: { safeParse(value: unknown): { success: boolean } },
  value: string
): string {
  if (!schema.safeParse(value).success) throw new StoragePathError('MALFORMED_STORAGE_SEGMENT');
  return value;
}

/** A file must not be uploaded for a TEST or malformed owner record. */
export function assertLiveStorageOwner(resource: unknown): void {
  if (!isLiveCanonicalRecord(resource)) throw new StoragePathError('MALFORMED_STORAGE_SCOPE');
}

export function bookingChatStoragePath(threadId: string, fileName: string): string {
  if (!BookingIdSchema.safeParse(threadId).success) storageSegment(CourseIdSchema, threadId);
  if (!STORAGE_FILE_NAME_PATTERN.test(fileName) || fileName.includes('..')) {
    throw new StoragePathError('MALFORMED_STORAGE_SEGMENT');
  }
  return `chat/${threadId}/${fileName}`;
}

export function participantAvatarStoragePath(participantId: string): string {
  return `participant-avatars/${storageSegment(ParticipantIdSchema, participantId)}/avatar.jpg`;
}

export function accountAvatarStoragePath(accountId: string): string {
  return `avatars/${storageSegment(AccountIdSchema, accountId)}`;
}

export function instructorAssetStoragePath(instructorId: string): string {
  return `instructors/${storageSegment(InstructorIdSchema, instructorId)}.jpg`;
}

export function courseCoverStoragePath(courseId: string): string {
  return `courses/${storageSegment(CourseIdSchema, courseId)}.webp`;
}
