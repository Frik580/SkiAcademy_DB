import { normalizeInstructorSpokenLanguages } from '@ski-academy/shared-domain/canonical/instructorSpokenLanguage';
import { type BookingInstructorCatalogueItem } from '@ski-academy/shared-domain';
import type { Instructor } from '../../../types';

export function toBookingCatalogueInstructor(item: BookingInstructorCatalogueItem): Instructor {
  return {
    id: item.instructorId,
    name: item.name,
    specialty: item.specialty ?? 'ski',
    rating: null,
    reviewsCount: 0,
    languages: normalizeInstructorSpokenLanguages(item.languages ?? []),
    experienceYears: item.experienceYears ?? 0,
    bio: item.bio ?? '',
    ...(item.bioRu ? { bioRu: item.bioRu } : {}),
    ...(item.bioEn ? { bioEn: item.bioEn } : {}),
    avatarUrl: item.avatarUrl ?? '',
    // `pricePerHour` is retained on Instructor for compatibility, but current
    // booking behavior must only receive the canonical KZT amount here.
    pricePerHour: item.pricePerHourKZT ?? 0,
    ...(item.pricePerHourKZT !== undefined ? { pricePerHourKZT: item.pricePerHourKZT } : {}),
    isAvailable: item.isAvailable,
    ...(item.publicPhoneNumber ? { publicPhoneNumber: item.publicPhoneNumber } : {}),
  };
}
