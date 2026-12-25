import { ParticipantLevelManager } from '../participant-progress/ParticipantLevelManager';
import { AdminModal } from '../admin/components/AdminModal';
import React from 'react';
import { UserProfile, Instructor, Booking, Review, Course } from '../../types';
import { SkillConfig } from '../../domain/achievements';
import { BookingChatModal } from '../bookings/components/BookingChatModal';
import { StudentSkillEvaluationModal } from '../profile/components/StudentSkillEvaluationModal';
import { useInstructorWorkspace } from './components/useInstructorWorkspace';
import { InstructorNotLinked } from './components/InstructorNotLinked';
import { InstructorDashboardHeader } from './components/InstructorDashboardHeader';
import { InstructorPublicContact } from './components/InstructorPublicContact';
import { InstructorBookingList } from './components/InstructorBookingList';
import { InstructorCourseSection } from './components/InstructorCourseSection';
import { InstructorStudents } from './components/InstructorStudents';
import { InstructorReviews } from './components/InstructorReviews';
import { updateOwnPublicInstructorPhone } from '../profile/profileService';
import { useNotifications } from '../notifications';
import { useLanguage } from '../../app/providers/LanguageContext';
import {
  CreateProposalModal,
  useBookingCollaborationStore,
  useInstructorBookingCollaboration,
} from '../booking-collaboration';
import { useBookingsStore } from '../bookings/bookingsStore';
import { HoldHeight, StableSection } from '../../ui/StableSection';
import type { InstructorLessonBookingItem } from '../booking-collaboration';
import { SecondarySettingFeedback } from '../settings/SecondarySettingFeedback';
import { useSettingsStore } from '../settings/settingsStore';

export interface InstructorWorkspaceProps {
  userProfile: UserProfile;
  instructors: Instructor[];
  lessonBookings: readonly InstructorLessonBookingItem[];
  reviews: Review[];
  courses: Course[];
  usersList: UserProfile[];
  skillConfig?: SkillConfig;
  reviewHasMore?: boolean;
  reviewLoadingMore?: boolean;
  onLoadMoreReviews?: () => void;
}

export const InstructorWorkspace: React.FC<InstructorWorkspaceProps> = (props) => {
  const workspace = useInstructorWorkspace(props);
  const { addNotification } = useNotifications();
  const { t: shellT } = useLanguage();
  const skillConfigConfirmed = useSettingsStore(
    (state) => state.secondaryReads.skillConfig.confirmed
  );
  const catalogueLoading = useBookingsStore(
    (state) => state.instructorCatalogueStatus === 'loading'
  );
  const bookingsLoading = useBookingCollaborationStore((state) => !state.loaded && !state.error);
  const collaboration = useInstructorBookingCollaboration({
    accountId: props.userProfile.uid,
    instructorId: props.userProfile.instructorId,
    onNotify: (type, title, message) => addNotification(type, title, message),
    t: shellT as (key: string) => string,
  });
  const {
    userProfile,
    instructors,
    courses,
    usersList,
    skillConfig,
    selectedChatBooking,
    closeChatModal,
    evalModalState,
    closeEvalModal,
    handleSaveStudentScores,
    t,
  } = workspace;

  if (!userProfile.instructorId) {
    return <InstructorNotLinked t={t} />;
  }

  return (
    <div className="space-y-8 animate-fade-in">
      <InstructorDashboardHeader workspace={workspace} />
      <StableSection id="instructor-contact" firstHeight={167}>
        <HoldHeight pending={!workspace.linkedInstructor && catalogueLoading} />
        {workspace.linkedInstructor && (
          <InstructorPublicContact
            key={workspace.linkedInstructor.id}
            value={workspace.linkedInstructor.publicPhoneNumber ?? ''}
            onSave={(phone) => updateOwnPublicInstructorPhone(userProfile.uid, phone)}
            t={t}
          />
        )}
      </StableSection>
      <StableSection id="instructor-courses" firstHeight={0}>
        <InstructorCourseSection
          accountId={userProfile.uid}
          instructorId={userProfile.instructorId!}
          t={t}
        />
      </StableSection>
      <StableSection id="instructor-bookings" firstHeight={0}>
        <HoldHeight pending={bookingsLoading} />
        <InstructorBookingList workspace={workspace} collaboration={collaboration} />
      </StableSection>
      <StableSection id="instructor-students" firstHeight={0}>
        <HoldHeight pending={bookingsLoading} />
        <InstructorStudents workspace={workspace} />
      </StableSection>
      <StableSection id="instructor-reviews" firstHeight={0}>
        <InstructorReviews workspace={workspace} />
      </StableSection>

      {selectedChatBooking && (
        <BookingChatModal
          booking={selectedChatBooking as unknown as Booking}
          currentUserProfile={userProfile}
          onClose={closeChatModal}
          instructors={instructors}
          courses={courses}
          usersList={usersList}
          fromInstructorPanel
        />
      )}

      <StudentSkillEvaluationModal
        isOpen={evalModalState.isOpen}
        readOnly={
          evalModalState.readOnly || !workspace.canAssessParticipant(evalModalState.participantId)
        }
        onClose={closeEvalModal}
        participantId={evalModalState.participantId}
        studentName={evalModalState.studentName}
        studentLevel={evalModalState.studentLevel}
        existingScores={evalModalState.existingScores}
        existingComments={evalModalState.existingComments}
        skillConfig={skillConfig}
        skillConfigConfirmed={skillConfigConfirmed}
        onSaveScores={handleSaveStudentScores}
        onReload={workspace.reloadEvalProgress}
      />

      {workspace.levelModal && (
        <AdminModal
          title={workspace.levelModal.studentName}
          closeLabel={shellT('cancel')}
          onClose={() => workspace.setLevelModal(null)}
          width="lg"
        >
          <SecondarySettingFeedback setting="skillConfig" t={shellT} />
          <ParticipantLevelManager
            accountId={userProfile.uid}
            participantId={workspace.levelModal.participantId}
            role="instructor"
            readOnly={!workspace.canAssessParticipant(workspace.levelModal.participantId)}
            config={skillConfig}
            showStage={skillConfigConfirmed}
            initial={workspace.progressById[workspace.levelModal.participantId]}
          />
        </AdminModal>
      )}
      <CreateProposalModal
        open={collaboration.createProposalParty !== null}
        instructorId={userProfile.instructorId!}
        participants={collaboration.createProposalParty?.participants ?? []}
        defaultSelectedParticipantIds={
          collaboration.createProposalParty?.selectedParticipantIds ?? []
        }
        maxParticipants={collaboration.maxParticipantsPerLesson}
        pricingPreview={
          collaboration.createProposalParty?.hourlyRateKzt !== undefined &&
          collaboration.surchargePerHourKzt !== undefined
            ? {
                hourlyRateKzt: collaboration.createProposalParty.hourlyRateKzt,
                surchargePerHourKzt: collaboration.surchargePerHourKzt,
              }
            : undefined
        }
        onClose={() => collaboration.setCreateProposalParty(null)}
        onSubmit={collaboration.handleCreateProposal}
      />
    </div>
  );
};
