import { toInstructor } from '../../../infrastructure/firebase';
import { isLiveCanonicalRecord } from '@ski-academy/shared-domain/canonical/canonicalScope';
import type { Instructor } from '../../../types';

export function liveCatalogueInstructors(
  documents: readonly { readonly id: string; readonly data: unknown }[]
): Instructor[] {
  return documents.flatMap((document) =>
    isLiveCanonicalRecord(document.data) ? [toInstructor(document.id, document.data)] : []
  );
}
