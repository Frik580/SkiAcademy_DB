import { useEffect } from 'react';
import { useDataSyncScope } from '../../../store/useDataSyncScope';
import { useAuthStore } from '../../auth/authStore';
import { useCourseEnrollmentStore } from '../../course-enrollments/courseEnrollmentStore';
import { courseFromProductCatalogItem } from '../courseCatalogProduct';
import { useCoursesStore } from '../coursesStore';

/** Presents the shared course catalogue as courses, whichever source filled it. No reads here. */
export const useCatalogueCourses = () => {
  const { catalogueScope } = useDataSyncScope();
  const firebaseUserId = useAuthStore((state) => state.firebaseUser?.uid);
  const authGeneration = useAuthStore((state) => state.authGeneration);
  const authLoading = useAuthStore((state) => state.authLoading);

  useEffect(() => {
    if (authLoading) return;
    const isCurrent = () =>
      !useAuthStore.getState().authLoading &&
      useAuthStore.getState().authGeneration === authGeneration &&
      useAuthStore.getState().firebaseUser?.uid === firebaseUserId;
    if (useCoursesStore.getState().catalogueScope !== catalogueScope) {
      useCoursesStore.setState({ catalogueScope, courses: [], publicCoursesStatus: 'loading' });
    }
    // The instructor workspace fills the courses itself, see `useCoursesSync`.
    if (catalogueScope !== 'full') return;

    const publish = (state: ReturnType<typeof useCourseEnrollmentStore.getState>) => {
      if (!isCurrent()) return;
      useCoursesStore.setState({
        courses: state.catalogRecords.flatMap((item) => {
          const course = courseFromProductCatalogItem(item);
          return course ? [course] : [];
        }),
        publicCoursesStatus: state.catalogStatus === 'idle' ? 'loading' : state.catalogStatus,
      });
    };
    const unsubscribe = useCourseEnrollmentStore.subscribe((state, previous) => {
      if (
        state.catalogRecords !== previous.catalogRecords ||
        state.catalogStatus !== previous.catalogStatus
      )
        publish(state);
    });
    publish(useCourseEnrollmentStore.getState());
    return unsubscribe;
  }, [authGeneration, authLoading, catalogueScope, firebaseUserId]);
};
