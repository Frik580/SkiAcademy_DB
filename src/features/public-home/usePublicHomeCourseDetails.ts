import { useLayoutEffect, useRef, useState } from 'react';
import {
  PublicHomeCourseDetailsSchema,
  publicHomeCourseDetailsPath,
} from '@ski-academy/shared-domain';
import { db, doc, getDoc } from '../../infrastructure/firebase';
import { queryCourseCatalogReadModels } from '../../lib/canonical/canonicalReadModelClient';
import { toCourseDetails, type PublicCourseDetails } from './publicHomeMapping';
import { useCourseEnrollmentStore } from '../course-enrollments/courseEnrollmentStore';
import { usePublicHomeStore } from './publicHomeStore';

export type PublicCourseDetailsState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' | 'error'; readonly courseId: string }
  | {
      readonly status: 'ready';
      readonly courseId: string;
      readonly details: PublicCourseDetails;
    };

const IDLE: PublicCourseDetailsState = { status: 'idle' };
const DETAILS_TIMEOUT_MS = 4_000;
const MAX_CATALOG_PAGES = 20;

/**
 * Projected cards have no texts. After a switch to the callables they stay on
 * screen until the first catalogue page replaces them.
 */
function cardsComeFromProjection(): boolean {
  const { owned, fallback } = usePublicHomeStore.getState();
  return owned || (fallback && !useCourseEnrollmentStore.getState().catalogPage);
}

async function readProjectedDetails(courseId: string): Promise<PublicCourseDetails> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const snapshot = await Promise.race([
      getDoc(doc(db, publicHomeCourseDetailsPath(courseId))),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), DETAILS_TIMEOUT_MS);
      }),
    ]);
    return toCourseDetails(PublicHomeCourseDetailsSchema.parse(snapshot.data()));
  } finally {
    clearTimeout(timer);
  }
}

/** Only the paged public catalogue carries the full course texts. */
async function readCallableDetails(courseId: string): Promise<PublicCourseDetails> {
  let cursor: string | undefined;
  for (let page = 0; page < MAX_CATALOG_PAGES; page += 1) {
    const result = await queryCourseCatalogReadModels({
      scope: 'public',
      page: cursor ? { cursor } : {},
    });
    const item = result.items.find((course) => course.courseId === courseId);
    if (item?.presentation) return toCourseDetails(item.presentation);
    if (!result.page?.next) break;
    cursor = result.page.next;
  }
  throw new Error('Course details are not available');
}

/**
 * Course texts are read only when a guest opens a card that came from the
 * projection. One read, then at most one callable fallback.
 */
export function usePublicHomeCourseDetails(
  courseId: string | undefined,
  courseRevision: number | undefined
): { readonly state: PublicCourseDetailsState; readonly retry: () => void } {
  const [state, setState] = useState<PublicCourseDetailsState>(IDLE);
  const [attempt, setAttempt] = useState(0);
  const projectedCourseId = useRef<string>();

  // Before paint: default texts must not flash while the real ones are loading.
  useLayoutEffect(() => {
    const isSameCourse = (current: PublicCourseDetailsState) =>
      current.status !== 'idle' && current.courseId === courseId;
    // A card opened from a callable already has its texts. A card opened from the
    // projection still needs them if the callables take over meanwhile.
    if (
      !courseId ||
      (!cardsComeFromProjection() && projectedCourseId.current !== courseId)
    ) {
      projectedCourseId.current = undefined;
      setState(IDLE);
      return;
    }
    projectedCourseId.current = courseId;
    let active = true;
    setState((current) =>
      isSameCourse(current) && current.status === 'ready'
        ? current
        : { status: 'loading', courseId }
    );
    void readProjectedDetails(courseId)
      .catch(() => readCallableDetails(courseId))
      .then(
        (details) => {
          if (active) setState({ status: 'ready', courseId, details });
        },
        () => {
          if (active)
            setState((current) =>
              isSameCourse(current) && current.status === 'ready'
                ? current
                : { status: 'error', courseId }
            );
        }
      );
    return () => {
      active = false;
    };
  }, [attempt, courseId, courseRevision]);

  // A render for the next course must not show the texts of the previous one.
  const current = state.status !== 'idle' && state.courseId === courseId ? state : IDLE;
  return { state: current, retry: () => setAttempt((value) => value + 1) };
}
