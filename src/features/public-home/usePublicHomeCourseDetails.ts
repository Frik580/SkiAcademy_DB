import { useLayoutEffect, useRef, useState } from 'react';
import type { PublicCourseDetails } from './publicHomeMapping';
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

/**
 * Projected cards have no texts. After a switch to the callables they stay on
 * screen until the first catalogue page replaces them.
 */
function cardsComeFromProjection(): boolean {
  const { owned, fallback } = usePublicHomeStore.getState();
  return owned || (fallback && !useCourseEnrollmentStore.getState().catalogPage);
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
    void import('./publicHomeCourseDetails')
      .then(({ readPublicCourseDetails }) => readPublicCourseDetails(courseId))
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
