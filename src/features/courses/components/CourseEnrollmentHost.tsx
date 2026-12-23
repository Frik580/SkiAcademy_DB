import React from 'react';
import { useCourseActions } from '../useCourseActions';
import { CourseEnrollmentModal } from './CourseEnrollmentModal';

type CourseEnrollmentHostProps = Omit<
  React.ComponentProps<typeof CourseEnrollmentModal>,
  'onEnroll'
>;

/** The enrollment commands load together with the form that sends them. */
export const CourseEnrollmentHost: React.FC<CourseEnrollmentHostProps> = (props) => {
  const { handleBookCourse } = useCourseActions();
  return <CourseEnrollmentModal {...props} onEnroll={handleBookCourse} />;
};
