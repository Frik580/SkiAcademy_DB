import { CourseDocumentSchema } from '@ski-academy/shared-domain/entities';
import type { Course } from '../../types';
import { buildCourseFromCanonicalAggregateAndContent } from './courseDisplay';

export function resolveCourseDocument(
  id: string,
  aggregate: Record<string, unknown>,
  catalogContent?: Record<string, unknown> | null,
  requireCatalogContent = false
): Course | null {
  const legacy = CourseDocumentSchema.safeParse(aggregate);
  if (legacy.success) {
    return { ...legacy.data, id };
  }
  return buildCourseFromCanonicalAggregateAndContent(
    id,
    aggregate,
    catalogContent,
    requireCatalogContent
  );
}

export function isLegacyCourseDocument(fields: Record<string, unknown>): boolean {
  return CourseDocumentSchema.safeParse(fields).success;
}
