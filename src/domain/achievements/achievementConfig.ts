import type {
  ParticipantLessonFeedbackReadModel,
  ParticipantLessonStatsEvidence,
} from '@ski-academy/shared-domain';
import { ActivityLogMetadata } from '../../types';
import {
  evaluateEarnedAchievements as evaluateCanonicalEarnedAchievements,
  isAchievementRuleMet as isCanonicalAchievementRuleMet,
} from './canonicalAchievementEvaluation';
import { DEFAULT_ACHIEVEMENTS_CONFIG } from './defaultAchievements';
import { DEFAULT_SKILL_CONFIG, SkillConfig, SkillItem } from './skillData';

export { DEFAULT_ACHIEVEMENTS_CONFIG };

export type AchievementRuleType =
  | 'lessons_completed'
  | 'hours_completed'
  | 'streak_weeks'
  | 'exercises_mastered'
  | 'level_up'
  | 'feedback_given'
  | 'homework_done'
  | 'course_graduate'
  | 'skill_items_max';

export interface AchievementRule {
  type: AchievementRuleType;
  count?: number;
  skillItemIds?: string[];
}

export interface AchievementDefinition {
  id: string;
  labelRu: string;
  labelEn: string;
  icon: string;
  order: number;
  rule: AchievementRule;
}

export interface AchievementsConfig {
  items: AchievementDefinition[];
}

export interface CanonicalAchievementProgress {
  readonly participantId: string;
  readonly level: number;
  readonly skillScores: Readonly<Record<string, number>>;
}

export interface CanonicalAccountReviewEvidence {
  readonly createdAtIso: string;
}

export interface AchievementEvaluationContext {
  readonly participantId: string;
  readonly lessonEvidence: readonly ParticipantLessonStatsEvidence[];
  readonly progress: CanonicalAchievementProgress;
  readonly lessonFeedback: readonly ParticipantLessonFeedbackReadModel[];
  readonly accountReviews: readonly CanonicalAccountReviewEvidence[];
  readonly skillConfig?: SkillConfig;
  /** Confirmed school timezone; undefined suppresses new timezone-sensitive awards. */
  readonly timeZone: string | undefined;
  readonly now?: Date;
}

export interface EvaluatedAchievement {
  id: string;
  icon: string;
  labelRu: string;
  labelEn: string;
  earnedAt?: string;
  order: number;
}

const LEGACY_ACHIEVEMENT_LABELS: Record<string, { ru: string; en: string }> = {
  section_master: { ru: 'Мастер секции', en: 'Section master' },
};

const normalizeRule = (rule: AchievementRule): AchievementRule => {
  switch (rule.type) {
    case 'lessons_completed':
    case 'hours_completed':
    case 'streak_weeks':
    case 'exercises_mastered':
      return { type: rule.type, count: rule.count ?? 1 };
    case 'skill_items_max':
      return {
        type: rule.type,
        skillItemIds: Array.isArray(rule.skillItemIds) ? rule.skillItemIds.filter(Boolean) : [],
      };
    case 'level_up':
    case 'feedback_given':
    case 'homework_done':
    case 'course_graduate':
      return { type: rule.type };
    default:
      return { type: rule.type };
  }
};

export const normalizeAchievementsConfig = (
  raw?: Partial<AchievementsConfig>
): AchievementsConfig => {
  const items = Array.isArray(raw?.items) ? raw!.items : DEFAULT_ACHIEVEMENTS_CONFIG.items;
  const normalized = items
    .filter(
      (item) =>
        item &&
        typeof item.id === 'string' &&
        item.id.trim().length > 0 &&
        typeof item.labelRu === 'string' &&
        typeof item.labelEn === 'string' &&
        item.rule &&
        typeof item.rule.type === 'string'
    )
    .map((item, index) => ({
      id: item.id.trim(),
      labelRu: item.labelRu.trim(),
      labelEn: item.labelEn.trim(),
      icon: item.icon?.trim() || '🏆',
      order: typeof item.order === 'number' ? item.order : index + 1,
      rule: normalizeRule(item.rule),
    }));

  const unique = new Map<string, AchievementDefinition>();
  normalized.forEach((item) => unique.set(item.id, item));

  return {
    items: Array.from(unique.values()).sort((a, b) => a.order - b.order),
  };
};

export const getAchievementLabel = (
  id: string,
  language: 'en' | 'ru',
  config: AchievementsConfig = DEFAULT_ACHIEVEMENTS_CONFIG,
  metadata?: Pick<ActivityLogMetadata, 'achievementLabelRu' | 'achievementLabelEn'>
): string => {
  if (metadata?.achievementLabelRu || metadata?.achievementLabelEn) {
    return language === 'ru'
      ? metadata.achievementLabelRu || metadata.achievementLabelEn || id
      : metadata.achievementLabelEn || metadata.achievementLabelRu || id;
  }

  const item = config.items.find((entry) => entry.id === id);
  if (item) return language === 'ru' ? item.labelRu : item.labelEn;

  const legacy = LEGACY_ACHIEVEMENT_LABELS[id];
  if (legacy) return language === 'ru' ? legacy.ru : legacy.en;

  return id;
};

export {
  achievementProductScope,
  participantAchievementSourceForRule,
  participantLessonFeedbackHomeworkDone,
} from './canonicalAchievementEvaluation';

export const isAchievementRuleMet = isCanonicalAchievementRuleMet;

export const evaluateEarnedAchievements = (
  ctx: AchievementEvaluationContext,
  config: AchievementsConfig = DEFAULT_ACHIEVEMENTS_CONFIG
) => evaluateCanonicalEarnedAchievements(ctx, config);

export const describeAchievementRule = (
  definition: AchievementDefinition,
  skillItems: SkillItem[] = DEFAULT_SKILL_CONFIG.items,
  language: 'en' | 'ru' = 'ru'
): string => {
  const rule = definition.rule;
  const isRu = language === 'ru';

  switch (rule.type) {
    case 'lessons_completed':
      return isRu
        ? `Завершено занятий: ${rule.count ?? 1}`
        : `Completed lessons: ${rule.count ?? 1}`;
    case 'hours_completed':
      return isRu ? `Часов на склоне: ${rule.count ?? 1}+` : `Hours on snow: ${rule.count ?? 1}+`;
    case 'streak_weeks':
      return isRu ? `Недель подряд: ${rule.count ?? 1}` : `Weeks in a row: ${rule.count ?? 1}`;
    case 'exercises_mastered':
      return isRu
        ? `Упражнений на max: ${rule.count ?? 1}`
        : `Exercises at max score: ${rule.count ?? 1}`;
    case 'level_up':
      return isRu ? 'Переход на новый уровень' : 'Level up';
    case 'feedback_given':
      return isRu ? 'Оставлен отзыв' : 'Review submitted';
    case 'homework_done':
      return isRu ? 'Выполнены все рекомендации' : 'All recommendations completed';
    case 'course_graduate':
      return isRu ? 'Завершён групповой курс' : 'Group course completed';
    case 'skill_items_max': {
      const titles = (rule.skillItemIds ?? [])
        .map((id) => skillItems.find((item) => item.id === id)?.title ?? id)
        .join(', ');
      return isRu ? `Max score: ${titles}` : `Max score: ${titles}`;
    }
    default:
      return rule.type;
  }
};
