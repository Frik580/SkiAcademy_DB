import { useCoursesStore } from '../courses/coursesStore';
import { usePublicHomeStore } from '../public-home/publicHomeStore';

/** Retry button of the catalogue. The callable client loads only when it is really needed. */
export async function retryCourseCatalog(): Promise<void> {
  useCoursesStore.getState().retryPublicCourses();
  // The nonce restarts the projection read, which reports its own state.
  if (usePublicHomeStore.getState().owned) return;
  const { reloadCourseCatalog } = await import('./useCourseEnrollmentReadSync');
  await reloadCourseCatalog();
}
