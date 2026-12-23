import { create } from 'zustand';
import { UserProfile, ActivityLog } from '../../types';
import { logger } from '../../shared';
import { canManageAdminRoles } from '../../lib/accessControl';
import type { TodayTaskRef } from '../student-cabinet/todayChecklist';
import type { SkillItem } from '../../domain/achievements';
import { notify, t } from '../../store/storeContext';
import { QUERY_LIMITS } from '../../shared';
import { useCabinetProgressParticipantSelectionStore } from '../student-cabinet/cabinetProgressParticipantSelectionStore';

/** Commands and Firestore writes load with the first change, not with the public page. */
const loadProfileService = () => import('./profileService');

type TodayChecklistRules = typeof import('../student-cabinet/todayChecklist');
let todayRules: TodayChecklistRules | undefined;

/**
 * The cabinet route waits for these rules before it renders: a checkbox must answer in the same
 * frame, and the public page must not carry them.
 */
export async function loadTodayChecklistRules(): Promise<TodayChecklistRules> {
  todayRules ??= await import('../student-cabinet/todayChecklist');
  return todayRules;
}

/** The profile is read after a possible download; a change never reaches another account. */
async function withTodayRules(
  get: () => ProfileState,
  change: (rules: TodayChecklistRules, profile: UserProfile, participantId: string) => Promise<void>
): Promise<void> {
  const accountId = get().userProfile?.uid;
  const participantId = selectedTodayParticipantId();
  if (!accountId || !participantId) return;
  const rules = todayRules ?? (await loadTodayChecklistRules());
  const { userProfile } = get();
  if (userProfile?.uid === accountId) await change(rules, userProfile, participantId);
}

export interface ProfileState {
  userProfile: UserProfile | null;
  /** True while a signed-in session awaits the first profile snapshot. */
  profileLoading: boolean;
  profileLoadError: boolean;
  profileRefreshNonce: number;
  canonicalReadyAccountId: string | null;
  usersList: UserProfile[];
  dismissedReviewIds: string[];
  activityLogs: ActivityLog[];
  usersPageSize: number;
  usersHasMore: boolean;
  activityLogsPageSize: number;
  activityLogsHasMore: boolean;

  setUserProfile: (profile: UserProfile | null) => void;
  setProfileLoading: (loading: boolean) => void;
  retryProfileLoad: () => void;
  setCanonicalReadyAccountId: (accountId: string | null) => void;
  syncUserProfileFromSnapshot: (profile: UserProfile | null) => void;
  setUsersList: (users: UserProfile[]) => void;
  setDismissedReviewIds: (ids: string[]) => void;
  setActivityLogs: (logs: ActivityLog[]) => void;
  setUsersHasMore: (hasMore: boolean) => void;
  setActivityLogsHasMore: (hasMore: boolean) => void;
  loadMoreUsers: () => void;
  loadMoreActivityLogs: () => void;
  resetUsersPagination: () => void;
  resetActivityLogsPagination: () => void;
  resetProfileState: () => void;

  handleUpdateProfile: (updatedData: Partial<UserProfile>) => Promise<void>;
  handleUpdateUserRole: (targetUid: string, newRole: 'admin' | 'user') => Promise<void>;
  handleAddUser: (newUser: UserProfile) => Promise<void>;
  handleUpdateUser: (updatedUser: UserProfile) => Promise<void>;
  handleDismissReview: (bookingId: string) => Promise<void>;
  handleToggleSkillToday: (skillItemId: string, pinned: boolean) => Promise<void>;
  handlePinSkillsToday: (skillItemIds: string[], skillItems: SkillItem[]) => Promise<void>;
  handleToggleTodayTaskComplete: (taskId: string, done: boolean) => Promise<void>;
  handleAddCustomTodayTask: (text: string) => Promise<void>;
  handleRemoveTodayTask: (task: TodayTaskRef) => Promise<void>;
}

const selectedTodayParticipantId = (): string | undefined =>
  useCabinetProgressParticipantSelectionStore.getState().selectedParticipantId;

export const useProfileStore = create<ProfileState>((set, get) => ({
  userProfile: null,
  profileLoading: false,
  profileLoadError: false,
  profileRefreshNonce: 0,
  canonicalReadyAccountId: null,
  usersList: [],
  dismissedReviewIds: [],
  activityLogs: [],
  usersPageSize: QUERY_LIMITS.users,
  usersHasMore: false,
  activityLogsPageSize: QUERY_LIMITS.activityLogs,
  activityLogsHasMore: false,

  setUserProfile: (profile) => set({ userProfile: profile }),
  setProfileLoading: (loading) => set({ profileLoading: loading }),
  retryProfileLoad: () =>
    set((state) => ({
      profileLoadError: false,
      profileLoading: true,
      profileRefreshNonce: state.profileRefreshNonce + 1,
    })),
  setCanonicalReadyAccountId: (accountId) => set({ canonicalReadyAccountId: accountId }),
  syncUserProfileFromSnapshot: (profile) =>
    set({ userProfile: profile, profileLoading: false, profileLoadError: false }),
  setUsersList: (users) => set({ usersList: users }),
  setDismissedReviewIds: (ids) => set({ dismissedReviewIds: ids }),
  setActivityLogs: (logs) => set({ activityLogs: logs }),
  setUsersHasMore: (usersHasMore) => set({ usersHasMore }),
  setActivityLogsHasMore: (activityLogsHasMore) => set({ activityLogsHasMore }),
  loadMoreUsers: () => set((s) => ({ usersPageSize: s.usersPageSize + QUERY_LIMITS.users })),
  loadMoreActivityLogs: () =>
    set((s) => ({ activityLogsPageSize: s.activityLogsPageSize + QUERY_LIMITS.activityLogs })),
  resetUsersPagination: () => set({ usersPageSize: QUERY_LIMITS.users, usersHasMore: false }),
  resetActivityLogsPagination: () =>
    set({ activityLogsPageSize: QUERY_LIMITS.activityLogs, activityLogsHasMore: false }),
  resetProfileState: () =>
    set({
      userProfile: null,
      profileLoading: false,
      profileLoadError: false,
      canonicalReadyAccountId: null,
      usersList: [],
      dismissedReviewIds: [],
      activityLogs: [],
    }),

  handleUpdateProfile: async (updatedData) => {
    const { userProfile } = get();
    if (!userProfile) return;
    try {
      const { updateUserProfileService } = await loadProfileService();
      await updateUserProfileService(userProfile.uid, updatedData, userProfile.instructorId);
    } catch (err) {
      logger.error('Profile update failed:', err);
      throw err;
    }
  },

  handleUpdateUserRole: async (targetUid, newRole) => {
    const { userProfile } = get();
    if (!canManageAdminRoles(userProfile)) {
      notify('error', t('accessDenied'), t('accessDeniedDesc'));
      return;
    }
    const { updateUserRoleService } = await loadProfileService();
    await updateUserRoleService(targetUid, newRole);
    notify('success', t('roleUpdated'), `${t('roleUpdatedDescPrefix')} ${newRole}.`);
  },

  handleAddUser: async (newUser) => {
    const { addUserService } = await loadProfileService();
    await addUserService(newUser);
  },

  handleUpdateUser: async (updatedUser) => {
    const { updateUserDataWithoutMoneyService } = await loadProfileService();
    await updateUserDataWithoutMoneyService(updatedUser);
  },

  handleDismissReview: async (bookingId) => {
    const { userProfile, dismissedReviewIds } = get();
    const userId = userProfile?.uid;
    if (!userId) return;

    const updated = Array.from(new Set([...dismissedReviewIds, bookingId]));
    set({ dismissedReviewIds: updated });
    localStorage.setItem(`alpine_glide_dismissed_reviews_${userId}`, JSON.stringify(updated));

    const { dismissReviewService } = await loadProfileService();
    await dismissReviewService(userId, bookingId);
  },

  handleToggleSkillToday: (skillItemId, pinned) =>
    withTodayRules(get, (rules, userProfile, participantId) =>
      commitParticipantTodayChecklist(
        set,
        get,
        userProfile,
        participantId,
        rules.buildToggleSkillTodayUpdate(userProfile, participantId, skillItemId, pinned)
      )
    ),

  handlePinSkillsToday: (skillItemIds, skillItems) =>
    withTodayRules(get, async (rules, userProfile, participantId) => {
      if (skillItemIds.length === 0) return;
      const addedTitles = rules.getNewlyPinnedSkillTitles(
        userProfile,
        participantId,
        skillItemIds,
        skillItems
      );
      const updated = rules.buildPinSkillsTodayUpdate(userProfile, participantId, skillItemIds);
      await commitParticipantTodayChecklist(set, get, userProfile, participantId, updated);
      if (addedTitles.length === 0) return;
      notify(
        'success',
        t('scRadarTasksAddedTitle'),
        addedTitles.map((title) => `• ${title}`).join('\n')
      );
    }),

  handleToggleTodayTaskComplete: (taskId, done) =>
    withTodayRules(get, (rules, userProfile, participantId) =>
      commitParticipantTodayChecklist(
        set,
        get,
        userProfile,
        participantId,
        rules.buildToggleTodayCompleteUpdate(userProfile, participantId, taskId, done)
      )
    ),

  handleAddCustomTodayTask: (text) =>
    withTodayRules(get, async (rules, userProfile, participantId) => {
      const updated = rules.buildAddCustomTodayTaskUpdate(userProfile, participantId, text);
      if (!updated) return;
      await commitParticipantTodayChecklist(set, get, userProfile, participantId, updated);
    }),

  handleRemoveTodayTask: (task) =>
    withTodayRules(get, (rules, userProfile, participantId) =>
      commitParticipantTodayChecklist(
        set,
        get,
        userProfile,
        participantId,
        rules.buildRemoveTodayTaskUpdate(userProfile, participantId, task)
      )
    ),
}));

async function commitParticipantTodayChecklist(
  set: (partial: Partial<ProfileState> | ((state: ProfileState) => Partial<ProfileState>)) => void,
  get: () => ProfileState,
  previousProfile: NonNullable<ProfileState['userProfile']>,
  participantId: string,
  updated: Partial<UserProfile>
): Promise<void> {
  const checklist = updated.participantTodayChecklists?.[participantId];
  if (!checklist) return;
  set({
    userProfile: {
      ...previousProfile,
      participantTodayChecklists: {
        ...(previousProfile.participantTodayChecklists ?? {}),
        [participantId]: checklist,
      },
    },
  });
  try {
    const { updateParticipantTodayChecklistService } = await loadProfileService();
    await updateParticipantTodayChecklistService(previousProfile.uid, participantId, checklist);
  } catch (err) {
    const current = get().userProfile;
    if (current?.participantTodayChecklists?.[participantId] === checklist) {
      set({ userProfile: previousProfile });
    }
    logger.error('Participant today checklist update failed:', err);
    throw err;
  }
}
