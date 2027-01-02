import { useCallback, useEffect, useRef, useState } from 'react';
import {
  drainPagedReadModelItems,
  type BookingId,
  type LessonBookingReadModel,
} from '@ski-academy/shared-domain';
import { queryLessonBookingReadModels } from '../../../lib/canonical/canonicalReadModelClient';
import { toFunctionsClientError } from '../../../lib/functions/functionsClient';
import type {
  AdminLessonBookingDetailState,
  AdminLessonBookingListState,
  AdminLessonBookingReadError,
  AdminLessonBookingRefreshResult,
  AdminLessonBookingView,
} from './lessonBookingAdminContracts';
import { mergeAdminLessonBookingItems } from './lessonBookingAdminUtils';
import { registerAdminLessonBookingsRevisionListener } from './adminLessonBookingsRevisionCoordinator';
import { useAdminFinanceRevisionRefresh } from '../finance/useAdminFinanceRevisionRefresh';
import { useAdminBookingChangeRequestsRevisionRefresh } from '../issues/useAdminBookingChangeRequestsRevisionRefresh';

const INITIAL_LIST: AdminLessonBookingListState = {
  items: [],
  loading: true,
  loadingMore: false,
  hasMore: false,
};

const INITIAL_DETAIL: AdminLessonBookingDetailState = { loading: false };

export function classifyAdminLessonBookingReadError(error: unknown): AdminLessonBookingReadError {
  return toFunctionsClientError(error).code === 'functions/permission-denied'
    ? 'permission-denied'
    : 'read-failed';
}

function replaceWithRevisionGuard(
  current: readonly LessonBookingReadModel[],
  incoming: readonly LessonBookingReadModel[]
): LessonBookingReadModel[] {
  const incomingIds = new Set(incoming.map((item) => item.bookingId));
  return mergeAdminLessonBookingItems(current, incoming).filter((item) =>
    incomingIds.has(item.bookingId)
  );
}

export async function drainAdminLessonBookingScope(
  scope: 'admin_hot' | 'admin_pending_guest' | 'admin_history'
): Promise<readonly LessonBookingReadModel[]> {
  return drainPagedReadModelItems({
    fetchPage: async (cursor) => {
      const page = await queryLessonBookingReadModels({
        scope,
        ...(cursor ? { cursor } : {}),
      });
      return {
        items: page.items,
        hasMore: page.hasMore,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
    },
  });
}

export function useAdminLessonBookingReadModels(input: {
  readonly enabled: boolean;
  readonly view: AdminLessonBookingView;
  readonly selectedBookingId?: BookingId;
  /** Follow every page. Only for a bounded scope: the history is read page by page. */
  readonly drainAll?: boolean;
}) {
  const { enabled, view, selectedBookingId, drainAll = false } = input;
  const listGeneration = useRef(0);
  const detailGeneration = useRef(0);
  const selectedBookingRef = useRef(selectedBookingId);
  selectedBookingRef.current = selectedBookingId;
  const [list, setList] = useState<AdminLessonBookingListState>(INITIAL_LIST);
  const [detail, setDetail] = useState<AdminLessonBookingDetailState>(INITIAL_DETAIL);

  const loadList = useCallback(
    async (
      cursor?: string,
      append = false,
      quiet = false
    ): Promise<AdminLessonBookingRefreshResult> => {
      const generation = ++listGeneration.current;
      if (!enabled) return { status: 'success' };
      setList((current) => ({
        ...(append || quiet ? current : INITIAL_LIST),
        loading: !append && !quiet,
        loadingMore: append,
        error: undefined,
      }));
      try {
        const expectedScope =
          view === 'history'
            ? ('admin_history' as const)
            : view === 'pending_guest'
              ? ('admin_pending_guest' as const)
              : ('admin_hot' as const);
        if (drainAll) {
          const items = await drainAdminLessonBookingScope(expectedScope);
          if (listGeneration.current !== generation) {
            return { status: 'success' };
          }
          setList({
            items: replaceWithRevisionGuard([], items),
            loading: false,
            loadingMore: false,
            hasMore: false,
          });
          return { status: 'success' };
        }
        const result = await queryLessonBookingReadModels({
          scope: expectedScope,
          ...(cursor ? { cursor } : {}),
        });
        if (listGeneration.current !== generation || result.scope !== expectedScope) {
          return { status: 'success' };
        }
        setList((current) => ({
          items: append
            ? mergeAdminLessonBookingItems(current.items, result.items)
            : replaceWithRevisionGuard(current.items, result.items),
          loading: false,
          loadingMore: false,
          hasMore: result.hasMore,
          ...(result.nextCursor ? { cursor: result.nextCursor } : {}),
        }));
        return { status: 'success' };
      } catch (error) {
        if (listGeneration.current !== generation) return { status: 'success' };
        setList((current) => ({
          ...current,
          loading: false,
          loadingMore: false,
          error: classifyAdminLessonBookingReadError(error),
        }));
        return { status: 'failure' };
      }
    },
    [drainAll, enabled, view]
  );

  const loadDetail = useCallback(
    async (
      bookingId = selectedBookingRef.current,
      quiet = false
    ): Promise<AdminLessonBookingRefreshResult> => {
      const generation = ++detailGeneration.current;
      if (!enabled || !bookingId) {
        setDetail(INITIAL_DETAIL);
        return { status: 'success' };
      }
      if (!quiet) {
        setDetail({ loading: true });
      }
      try {
        const result = await queryLessonBookingReadModels({
          scope: 'admin_detail',
          bookingId,
        });
        if (
          detailGeneration.current !== generation ||
          selectedBookingRef.current !== bookingId ||
          result.scope !== 'admin_detail'
        ) {
          return { status: 'success' };
        }
        const incoming = result.items[0];
        setDetail((current) => ({
          item:
            incoming && current.item?.bookingId === incoming.bookingId
              ? mergeAdminLessonBookingItems([current.item], [incoming])[0]
              : incoming,
          loading: false,
        }));
        return { status: 'success' };
      } catch (error) {
        if (detailGeneration.current !== generation || selectedBookingRef.current !== bookingId) {
          return { status: 'success' };
        }
        setDetail({
          loading: false,
          error: classifyAdminLessonBookingReadError(error),
        });
        return { status: 'failure' };
      }
    },
    [enabled]
  );

  const loadListRef = useRef(loadList);
  loadListRef.current = loadList;
  const loadDetailRef = useRef(loadDetail);
  loadDetailRef.current = loadDetail;

  useEffect(() => {
    if (!enabled) {
      listGeneration.current += 1;
      setList({ ...INITIAL_LIST, loading: false });
      return;
    }
    void loadList();
    return () => {
      listGeneration.current += 1;
    };
  }, [enabled, loadList]);

  useEffect(() => {
    void loadDetail(selectedBookingId);
    return () => {
      detailGeneration.current += 1;
    };
  }, [loadDetail, selectedBookingId]);

  useEffect(() => {
    if (!enabled || view === 'history') return;
    return registerAdminLessonBookingsRevisionListener(() => {
      void loadListRef.current(undefined, false, true);
      const bookingId = selectedBookingRef.current;
      if (bookingId) {
        void loadDetailRef.current(bookingId, true);
      }
    });
  }, [enabled, view]);

  useAdminFinanceRevisionRefresh(
    () => {
      const bookingId = selectedBookingRef.current;
      if (bookingId) {
        void loadDetailRef.current(bookingId, true);
      }
    },
    enabled && view !== 'history' && Boolean(selectedBookingId)
  );

  useAdminBookingChangeRequestsRevisionRefresh(
    () => {
      const bookingId = selectedBookingRef.current;
      if (bookingId) {
        void loadDetailRef.current(bookingId, true);
      }
    },
    enabled && view !== 'history' && Boolean(selectedBookingId)
  );

  const refreshBooking = useCallback(
    async (bookingId: BookingId): Promise<AdminLessonBookingRefreshResult> => {
      const [listResult, detailResult] = await Promise.all([
        loadList(),
        selectedBookingRef.current === bookingId
          ? loadDetail(bookingId)
          : Promise.resolve({ status: 'success' as const }),
      ]);
      return listResult.status === 'success' && detailResult.status === 'success'
        ? { status: 'success' }
        : { status: 'failure' };
    },
    [loadDetail, loadList]
  );

  return {
    list,
    detail,
    retryList: () => loadList(),
    retryDetail: () => loadDetail(),
    loadMore: () =>
      list.hasMore && list.cursor && !list.loadingMore
        ? loadList(list.cursor, true)
        : Promise.resolve(),
    refreshBooking,
  };
}
