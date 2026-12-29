import { useLayoutEffect, useRef } from 'react';
import { queryCourseEnrollmentReadModels } from '../../lib/canonical/canonicalReadModelClient';
import { useAccountCourseSessionStore } from './accountCourseSessionStore';
import { mergeCourseEnrollmentRecords } from './courseEnrollmentViewModel';
import type { CourseEnrollmentCabinetItem } from './courseEnrollmentContracts';

type SessionItems = ReadonlyMap<string, CourseEnrollmentCabinetItem>;

let pending:
  | {
      accountId: string;
      generation: number;
      promise: Promise<void>;
      items: Promise<SessionItems | undefined>;
    }
  | undefined;

/**
 * The complete account_hot answer under way for this Account, if any: it already contains the hot
 * enrollments of every managed Participant. Resolves to undefined when it fails or is discarded.
 */
export function pendingAccountCourseSessions(
  accountId: string
): Promise<SessionItems | undefined> | undefined {
  const { generation } = useAccountCourseSessionStore.getState();
  return pending?.accountId === accountId && pending.generation === generation
    ? pending.items
    : undefined;
}

/** Exhaust the bounded hot pages once per surface entry or command, never on a clock tick. */
export function refreshAccountCourseSessions(afterCommand = false): Promise<void> {
  const { accountId, generation } = useAccountCourseSessionStore.getState();
  if (!accountId) return Promise.resolve();
  if (pending?.generation === generation) {
    if (!afterCommand) return pending.promise;
    return pending.promise
      .catch(() => undefined)
      .then(() => {
        const state = useAccountCourseSessionStore.getState();
        if (state.accountId === accountId && state.generation === generation) {
          return refreshAccountCourseSessions();
        }
      });
  }
  const isCurrent = () => {
    const state = useAccountCourseSessionStore.getState();
    return state.accountId === accountId && state.generation === generation;
  };
  useAccountCourseSessionStore.setState({ error: undefined });
  const loading = (async () => {
    let items = new Map<string, CourseEnrollmentCabinetItem>();
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      const page = await queryCourseEnrollmentReadModels({
        scope: 'account_hot',
        ...(cursor ? { cursor } : {}),
      });
      if (!isCurrent()) return undefined;
      items = mergeCourseEnrollmentRecords(items, page);
      if (!page.hasMore) break;
      if (!page.nextCursor || cursors.has(page.nextCursor)) {
        throw new Error('Account course session pagination did not advance.');
      }
      cursor = page.nextCursor;
      cursors.add(cursor);
    } while (cursor !== undefined);
    useAccountCourseSessionStore.setState({
      items: [...items.values()],
      loaded: true,
      error: undefined,
    });
    return items;
  })();
  const promise = loading
    .then(() => undefined)
    .catch((error: unknown) => {
      if (isCurrent()) {
        useAccountCourseSessionStore.setState({
          error: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    })
    .finally(() => {
      if (pending?.generation === generation) pending = undefined;
    });
  pending = { accountId, generation, promise, items: loading.catch(() => undefined) };
  return promise;
}

export function useAccountCourseSessionSync(
  enabled: boolean,
  accountId: string | undefined,
  authGeneration = 0
) {
  const ownership = useRef<{
    accountId?: string;
    authGeneration: number;
    token: object;
  }>();
  // Before the effects that join this read instead of asking for the same enrollments.
  useLayoutEffect(() => {
    const store = useAccountCourseSessionStore.getState();
    const scopeAccountId = enabled ? accountId : undefined;
    if (
      !ownership.current ||
      ownership.current.accountId !== scopeAccountId ||
      ownership.current.authGeneration !== authGeneration ||
      store.accountId !== scopeAccountId
    ) {
      store.reset(scopeAccountId);
    }
    const token = {};
    ownership.current = { accountId: scopeAccountId, authGeneration, token };
    const generation = useAccountCourseSessionStore.getState().generation;
    if (enabled && accountId) void refreshAccountCourseSessions().catch(() => undefined);
    return () => {
      // StrictMode replays setup synchronously: retain its in-flight read, without a timer.
      queueMicrotask(() => {
        const current = useAccountCourseSessionStore.getState();
        if (ownership.current?.token === token && current.generation === generation)
          current.reset();
      });
    };
  }, [enabled, accountId, authGeneration]);
}
