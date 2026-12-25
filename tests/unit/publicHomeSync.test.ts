import { createElement, type ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicHome } from '@ski-academy/shared-domain';
import { useAuthStore } from '../../src/features/auth/authStore';
import { useSessionSync } from '../../src/features/auth/sync/useSessionSync';
import { useBookingsStore } from '../../src/features/bookings/bookingsStore';
import { useBookingsSync } from '../../src/features/bookings/sync/useBookingsSync';
import { useCourseEnrollmentStore } from '../../src/features/course-enrollments/courseEnrollmentStore';
import { retryCourseCatalog } from '../../src/features/course-enrollments/retryCourseCatalog';
import { useCourseCatalogReadSync } from '../../src/features/course-enrollments/useCourseEnrollmentReadSync';
import { useCoursesStore } from '../../src/features/courses/coursesStore';
import { useCatalogueCourses } from '../../src/features/courses/sync/useCatalogueCourses';
import { useCoursesSync } from '../../src/features/courses/sync/useCoursesSync';
import {
  publicHomeCacheKey,
  writePublicHomeCache,
} from '../../src/features/public-home/publicHomeCache';
import { usePublicHomeStore } from '../../src/features/public-home/publicHomeStore';
import { usePublicHomeCourseDetails } from '../../src/features/public-home/usePublicHomeCourseDetails';
import {
  PUBLIC_HOME_TIMEOUT_MS,
  usePublicHomeSync,
} from '../../src/features/public-home/usePublicHomeSync';
import { useUiStore } from '../../src/features/shell/uiStore';
import {
  prefetchPublicDocument,
  takePublicDocument,
} from '../../src/infrastructure/firebase/publicDocumentRest';
import { resetAuthScopedCatalogues, resetUserScopedStores } from '../../src/store/resetDataStores';
import { publicHome, publicHomeCourse, publicHomeInstructor } from '../helpers/publicHomeFixtures';

const PROJECT = 'demo-public-home';
const firebase = vi.hoisted(() => ({
  auth: { currentUser: null as User | null },
  observeAuth: vi.fn(),
  signOut: vi.fn(),
  scoped: vi.fn(),
  watch: vi.fn(),
  getDoc: vi.fn(),
  rest: vi.fn(),
  appCheckToken: vi.fn(),
}));
const callables = vi.hoisted(() => ({
  courses: vi.fn(),
  instructors: vi.fn(),
  summaries: vi.fn(),
  reviews: vi.fn(),
  account: vi.fn(),
}));

vi.mock('firebase/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/auth')>()),
  onAuthStateChanged: firebase.observeAuth,
}));
vi.mock('../../src/infrastructure/firebase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/infrastructure/firebase')>()),
  app: { options: { projectId: 'demo-public-home' } },
  auth: firebase.auth,
  doc: (_db: unknown, path: string) => path,
  getDoc: firebase.getDoc,
  onSnapshot: firebase.watch,
  handleFirestoreError: vi.fn(),
  takePublicDocument: firebase.rest,
}));
vi.mock('../../src/lib/functions/functionsClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/functions/functionsClient')>()),
  callFunction: firebase.scoped,
}));
vi.mock('../../src/infrastructure/firebase/webAppCheck', () => ({
  initializeWebAppCheck: vi.fn(),
  getWebAppCheckToken: firebase.appCheckToken,
}));
vi.mock('../../src/features/auth/authSessionService', () => ({
  signOutService: firebase.signOut,
  getCurrentAuthenticatedUser: () => firebase.auth.currentUser,
}));
vi.mock('../../src/lib/canonical/canonicalReadModelClient', () => ({
  queryCourseCatalogReadModels: callables.courses,
  queryBookingInstructorCatalogueReadModels: callables.instructors,
  queryAccountInstructorReviewReadModels: callables.account,
  queryInstructorReviewReadModels: callables.reviews,
  queryPublicInstructorRatingSummaries: callables.summaries,
}));

const HOME = 'public_read_models/home';
type Watcher = {
  path: string;
  next: (snapshot: unknown) => void;
  fail: (error: unknown) => void;
  stop: ReturnType<typeof vi.fn>;
};
let watchers: Watcher[] = [];
const homeWatchers = () => watchers.filter((item) => item.path === HOME);
const live = () => homeWatchers().filter((item) => !item.stop.mock.calls.length);

function answer(home: PublicHome | Record<string, unknown> | undefined, fromCache = false) {
  act(() =>
    homeWatchers()
      .at(-1)!
      .next({
        exists: () => home !== undefined,
        data: () => home,
        metadata: { fromCache },
      })
  );
}
const courseIds = () => useCoursesStore.getState().courses.map(({ id }) => id);
const instructorIds = () => useBookingsStore.getState().instructors.map(({ id }) => id);
const operational = (id: string) => useCourseEnrollmentStore.getState().catalogByCourseId.get(id);
const callableReads = () =>
  [callables.courses, callables.summaries, firebase.scoped].reduce(
    (sum, mock) => sum + mock.mock.calls.length,
    0
  );

function publishAuth(uid?: string) {
  firebase.auth.currentUser = uid ? ({ uid } as User) : null;
  firebase.observeAuth.mock.calls.at(-1)![1](firebase.auth.currentUser);
}

/** The realtime part is a separate chunk: wait until it is loaded and subscribed. */
const settle = () =>
  act(async () => {
    await Promise.resolve();
    await import('../../src/features/public-home/publicHomeRealtime');
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });

/** The same wiring as StoreSyncHost and StoreSync. */
async function mount(pathname = '/') {
  const view = renderHook(
    () => {
      const { pathname: path } = useLocation();
      useSessionSync();
      const owned = usePublicHomeSync(path === '/');
      useBookingsSync(owned);
      useCourseCatalogReadSync(!owned);
      useCatalogueCourses();
      useCoursesSync(true);
      return { owned, navigate: useNavigate() };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(MemoryRouter, { initialEntries: [pathname] }, children),
    }
  );
  await settle();
  return view;
}

const callableCatalog = {
  scope: 'public',
  page: { scopeKey: 'live', next: null, revisions: [null, null] },
  items: [],
};

describe('public home projection client', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('VITE_PUBLIC_HOME_READ_MODEL', 'true');
    localStorage.clear();
    watchers = [];
    firebase.auth.currentUser = null;
    usePublicHomeStore.setState({ owned: false, fallback: false, answered: false });
    // Most cases check the listener: here the first REST read brings no answer.
    firebase.rest.mockRejectedValue(new Error('network'));
    useAuthStore.setState({ firebaseUser: null, authLoading: true, authGeneration: 0 });
    useUiStore.setState({ reviewsInstructor: null });
    resetUserScopedStores();
    resetAuthScopedCatalogues();
    firebase.observeAuth.mockImplementation((_auth, receive) => {
      receive(firebase.auth.currentUser);
      return vi.fn();
    });
    firebase.watch.mockImplementation((path: string, ...rest: unknown[]) => {
      const [next, fail] = rest.filter((item) => typeof item === 'function') as [
        Watcher['next'],
        Watcher['fail'],
      ];
      const stop = vi.fn();
      watchers.push({ path, next, fail, stop });
      return stop;
    });
    firebase.scoped.mockResolvedValue({
      docs: [],
      cursor: null,
      runtimePath: null,
      revision: null,
    });
    callables.courses.mockResolvedValue(callableCatalog);
    callables.instructors.mockResolvedValue({ items: [] });
    callables.summaries.mockResolvedValue({ scope: 'public_summaries', summaries: [] });
    callables.account.mockResolvedValue({
      scope: 'account_reviews',
      reviews: [],
      bookingStates: [],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('shows courses, instructors and ratings with one read and no callable (C1)', async () => {
    await mount();
    expect(live()).toHaveLength(1);
    answer(publicHome());
    expect(courseIds()).toEqual(['course_live']);
    expect(useCoursesStore.getState().publicCoursesStatus).toBe('ready');
    expect(useBookingsStore.getState()).toMatchObject({
      instructorCatalogueStatus: 'ready',
      instructors: [{ id: 'ins_live', rating: 4.5, reviewsCount: 2, pricePerHourKZT: 25_000 }],
    });
    expect(operational('course_live')).toMatchObject({
      priceMinorUnits: 25_000,
      availableSeats: 4,
      isEnrollmentEligible: true,
    });
    await act(async () => undefined);
    expect(callableReads()).toBe(0);
    expect(homeWatchers()).toHaveLength(1);
  });

  it('keeps the old mechanism when the flag is off', async () => {
    vi.stubEnv('VITE_PUBLIC_HOME_READ_MODEL', 'false');
    await mount();
    await waitFor(() => expect(callables.courses).toHaveBeenCalled());
    expect(firebase.scoped).toHaveBeenCalled();
    expect(homeWatchers()).toHaveLength(0);
  });

  it('shows the cache at once but opens enrollment only after the server answer', async () => {
    writePublicHomeCache(PROJECT, publicHome({ revision: 9 }));
    await mount();
    expect(courseIds()).toEqual(['course_live']);
    expect(instructorIds()).toEqual(['ins_live']);
    expect(useCourseEnrollmentStore.getState().catalogStatus).toBe('loading');
    // A rebuilt projection may start from a lower revision: the server still wins.
    answer(
      publicHome({
        revision: 1,
        courses: [publicHomeCourse('course_new', { priceKzt: 30_000 })],
      })
    );
    expect(courseIds()).toEqual(['course_new']);
    expect(useCourseEnrollmentStore.getState().catalogStatus).toBe('ready');
    expect(operational('course_live')).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(publicHomeCacheKey(PROJECT))!).home.revision).toBe(1);
  });

  it('replaces the whole catalogue on every update', async () => {
    await mount();
    answer(publicHome());
    answer(
      publicHome({
        revision: 2,
        courses: [publicHomeCourse('course_b')],
        instructors: [
          publicHomeInstructor('ins_b', { rating: null, reviewsCount: 0, ratingCounts: undefined }),
        ],
      })
    );
    expect(courseIds()).toEqual(['course_b']);
    expect(instructorIds()).toEqual(['ins_b']);
    expect(useBookingsStore.getState().instructors[0]).toMatchObject({
      rating: null,
      reviewsCount: 0,
    });
  });

  it.each([
    ['missing', () => answer(undefined)],
    ['of an unknown schema', () => answer({ ...publicHome(), schemaVersion: 2 })],
    ['corrupt', () => answer({ ...publicHome(), courses: [{ title: 1 }] })],
  ])('drops cached data and switches once when the document is %s (C2)', async (_name, act_) => {
    writePublicHomeCache(PROJECT, publicHome());
    const { result } = await mount();
    act_();
    expect(result.current.owned).toBe(false);
    expect(localStorage.getItem(publicHomeCacheKey(PROJECT))).toBeNull();
    expect(courseIds()).toEqual([]);
    expect(instructorIds()).toEqual([]);
    await waitFor(() => expect(callables.courses).toHaveBeenCalledTimes(1));
    expect(firebase.scoped).toHaveBeenCalledTimes(1);
    expect(live()).toHaveLength(0);
    expect(homeWatchers()).toHaveLength(1);
  });

  it('switches once on an access error and keeps cached cards meanwhile (C2)', async () => {
    writePublicHomeCache(PROJECT, publicHome());
    await mount();
    act(() => homeWatchers()[0]!.fail({ code: 'permission-denied' }));
    expect(courseIds()).toEqual(['course_live']);
    await waitFor(() => expect(callables.courses).toHaveBeenCalledTimes(1));
    expect(live()).toHaveLength(0);
  });

  it('switches after the timeout and ignores a late answer (C2)', async () => {
    vi.useFakeTimers();
    await mount();
    answer(undefined, true);
    expect(callables.courses).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(PUBLIC_HOME_TIMEOUT_MS));
    expect(callables.courses).toHaveBeenCalledTimes(1);
    answer(publicHome());
    expect(courseIds()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(10 * PUBLIC_HOME_TIMEOUT_MS));
    expect(callables.courses).toHaveBeenCalledTimes(1);
  });

  it('reports the error offline, keeps the cards and recovers without callables', async () => {
    vi.useFakeTimers();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    writePublicHomeCache(PROJECT, publicHome());
    await mount();
    await act(() => vi.advanceTimersByTimeAsync(PUBLIC_HOME_TIMEOUT_MS));
    expect(useCoursesStore.getState().publicCoursesStatus).toBe('error');
    expect(courseIds()).toEqual(['course_live']);
    expect(callableReads()).toBe(0);
    online.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event('online')));
    answer(publicHome({ revision: 3 }));
    expect(useCoursesStore.getState().publicCoursesStatus).toBe('ready');
    await act(() => vi.advanceTimersByTimeAsync(PUBLIC_HOME_TIMEOUT_MS));
    expect(callableReads()).toBe(0);
  });

  it('retries with a new subscription instead of a callable', async () => {
    await mount();
    await act(async () => retryCourseCatalog());
    await settle();
    expect(homeWatchers()).toHaveLength(2);
    expect(live()).toHaveLength(1);
    expect(callables.courses).not.toHaveBeenCalled();
  });

  it('hands over on login and logout without mixing data (C4)', async () => {
    const { result } = await mount();
    answer(publicHome());
    const guest = homeWatchers()[0]!;
    act(() => publishAuth('account_a'));
    expect(result.current.owned).toBe(false);
    expect(guest.stop).toHaveBeenCalledTimes(1);
    expect(courseIds()).toEqual([]);
    // Neither a late snapshot nor the revoked guest access may touch the session.
    answer(publicHome({ revision: 2 }));
    act(() => guest.fail({ code: 'permission-denied' }));
    expect(courseIds()).toEqual([]);
    expect(usePublicHomeStore.getState().fallback).toBe(false);
    await waitFor(() => expect(callables.courses).toHaveBeenCalled());
    expect(callables.courses).toHaveBeenLastCalledWith({ scope: 'product', page: {} });
    expect(callables.instructors).toHaveBeenCalledTimes(1);

    act(() => publishAuth());
    expect(result.current.owned).toBe(true);
    await settle();
    expect(live()).toHaveLength(1);
    answer(publicHome());
    expect(courseIds()).toEqual(['course_live']);
    expect(instructorIds()).toEqual(['ins_live']);
  });

  it('never reads the projection for a signed-in account (C5)', async () => {
    firebase.auth.currentUser = { uid: 'account_a' } as User;
    await mount();
    await waitFor(() => expect(callables.courses).toHaveBeenCalled());
    expect(homeWatchers()).toHaveLength(0);
  });

  it('drops a callable answer that arrives after the projection took over', async () => {
    let resolve!: (value: unknown) => void;
    callables.courses.mockReturnValue(new Promise((done) => (resolve = done)));
    const { result } = await mount('/cabinet');
    await waitFor(() => expect(callables.courses).toHaveBeenCalled());
    act(() => result.current.navigate('/'));
    await settle();
    answer(publicHome());
    await act(async () => resolve(callableCatalog));
    expect(courseIds()).toEqual(['course_live']);
  });

  it('closes enrollment when a course starts on an open page (C7)', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-21T00:00:00Z') });
    await mount();
    const seconds = Date.now() / 1_000 + 600;
    answer(
      publicHome({
        courses: [publicHomeCourse('course_live', { startAt: { seconds, nanoseconds: 0 } })],
      })
    );
    expect(operational('course_live')!.isEnrollmentEligible).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(601_000));
    expect(operational('course_live')).toMatchObject({
      isEnrollmentEligible: false,
      isCapacityFrozen: true,
    });
    expect(callableReads()).toBe(0);
  });

  it('does not roll back a card refreshed by a booking command (C6)', async () => {
    await mount();
    answer(publicHome());
    const refreshed = { ...operational('course_live')!, revision: 5, availableSeats: 0 };
    act(() =>
      useCourseEnrollmentStore
        .getState()
        .mergeCatalog(new Map([['course_live', refreshed as never]]))
    );
    answer(publicHome({ revision: 2 }));
    expect(operational('course_live')!.availableSeats).toBe(0);
    answer(
      publicHome({
        revision: 3,
        courses: [
          publicHomeCourse('course_live', { courseRevision: 6 as never, availableSeats: 1 }),
        ],
      })
    );
    expect(operational('course_live')!.availableSeats).toBe(1);
  });

  it('loads reviews on open and keeps the other ratings', async () => {
    callables.reviews.mockResolvedValue({
      scope: 'instructor_reviews',
      reviews: [],
      hasMore: false,
      summary: {
        instructorId: 'ins_live',
        rating: 5,
        reviewsCount: 3,
        ratingCounts: [0, 0, 0, 0, 3],
        revision: 3,
        updatedAt: { seconds: 1, nanoseconds: 0 },
      },
    });
    await mount();
    answer(
      publicHome({ instructors: [publicHomeInstructor('ins_live'), publicHomeInstructor('ins_b')] })
    );
    act(() => useUiStore.setState({ reviewsInstructor: { id: 'ins_live' } as never }));
    await waitFor(() =>
      expect(useBookingsStore.getState().instructors).toMatchObject([
        { id: 'ins_live', rating: 5 },
        { id: 'ins_b', rating: 4.5 },
      ])
    );
    expect(callables.summaries).not.toHaveBeenCalled();
  });

  /** The real reading module; only the App Check token, the network and the clock are controlled. */
  describe('switch between the projection and the callables', () => {
    type Request = {
      signal: AbortSignal;
      respond: (home: PublicHome) => Promise<void>;
      fail: () => Promise<void>;
    };
    let requests: Request[];
    let issueToken: () => Promise<void>;

    const encode = (value: unknown): Record<string, unknown> => {
      if (value === null) return { nullValue: null };
      if (typeof value === 'string') return { stringValue: value };
      if (typeof value === 'boolean') return { booleanValue: value };
      if (typeof value === 'number') return { doubleValue: value };
      if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
      return { mapValue: { fields: encodeFields(value as object) } };
    };
    const encodeFields = (value: object) =>
      Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .map(([key, item]) => [key, encode(item)])
      );
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    beforeEach(() => {
      vi.useFakeTimers();
      requests = [];
      vi.stubEnv('VITE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY', 'key');
      const token = new Promise<string>((resolve) => {
        issueToken = async () => {
          resolve('token');
          await wait(0);
        };
      });
      firebase.appCheckToken.mockReturnValue(token);
      firebase.rest.mockImplementation(takePublicDocument);
      // The server may answer a cancelled request too, so the mock does not react to the signal.
      vi.stubGlobal('fetch', (url: string, { signal }: { signal: AbortSignal }) => {
        expect(url).toContain(HOME);
        return new Promise((resolve, reject) => {
          requests.push({
            signal,
            respond: async (home) => {
              resolve(new Response(JSON.stringify({ fields: encodeFields(home) })));
              await wait(0);
            },
            fail: async () => {
              reject(new TypeError('Failed to fetch'));
              await wait(0);
            },
          });
        });
      });
    });
    afterEach(() => {
      cleanup();
      vi.unstubAllGlobals();
    });

    const expectCallablesOnly = () => {
      expect(usePublicHomeStore.getState()).toMatchObject({ fallback: true, answered: false });
      expect(callables.courses).toHaveBeenCalledTimes(1);
      expect(courseIds()).toEqual([]);
      expect(localStorage.getItem(publicHomeCacheKey(PROJECT))).toBeNull();
      expect(live()).toHaveLength(0);
    };

    it('uses one read when App Check answers in time', async () => {
      prefetchPublicDocument(HOME);
      await mount();
      await wait(PUBLIC_HOME_TIMEOUT_MS - 1_000);
      expect(requests).toHaveLength(0);
      await issueToken();
      await requests[0]!.respond(publicHome());
      expect(courseIds()).toEqual(['course_live']);
      await wait(10 * PUBLIC_HOME_TIMEOUT_MS);
      expect(requests).toHaveLength(1);
      expect(callableReads()).toBe(0);
    });

    it.each([true, false])(
      'never sends the read when App Check answers after the switch (early: %s)',
      async (early) => {
        if (early) prefetchPublicDocument(HOME);
        await mount();
        await wait(PUBLIC_HOME_TIMEOUT_MS);
        expect(callables.courses).toHaveBeenCalledTimes(1);
        await issueToken();
        await wait(10 * PUBLIC_HOME_TIMEOUT_MS);
        expect(requests).toHaveLength(0);
        expectCallablesOnly();
      }
    );

    it('cancels a read sent just before the switch and ignores its late answer', async () => {
      prefetchPublicDocument(HOME);
      await mount();
      await wait(PUBLIC_HOME_TIMEOUT_MS - 1);
      await issueToken();
      // Already on its way: this read cannot be avoided.
      expect(requests).toHaveLength(1);
      expect(requests[0]!.signal.aborted).toBe(false);
      await wait(1);
      expect(requests[0]!.signal.aborted).toBe(true);
      await requests[0]!.respond(publicHome());
      await wait(10 * PUBLIC_HOME_TIMEOUT_MS);
      // Nothing new was started after the switch, and nothing was overwritten.
      expect(requests).toHaveLength(1);
      expectCallablesOnly();
    });

    it('starts nothing when the network error arrives after the switch', async () => {
      await mount();
      await issueToken();
      await wait(PUBLIC_HOME_TIMEOUT_MS);
      await requests[0]!.fail();
      await settle();
      await act(async () => void window.dispatchEvent(new Event('online')));
      await wait(10 * PUBLIC_HOME_TIMEOUT_MS);
      expect(requests).toHaveLength(1);
      expect(homeWatchers()).toHaveLength(0);
      expectCallablesOnly();
    });

    it('stops the listener that replaced a failed read when the callables take over', async () => {
      await mount();
      await issueToken();
      await requests[0]!.fail();
      await settle();
      expect(live()).toHaveLength(1);
      expect(callableReads()).toBe(0);
      await wait(PUBLIC_HOME_TIMEOUT_MS);
      expect(live()).toHaveLength(0);
      answer(publicHome());
      expect(requests).toHaveLength(1);
      expectCallablesOnly();
    });

    it('sends nothing for an account that signs in while App Check is pending', async () => {
      prefetchPublicDocument(HOME);
      await mount();
      act(() => publishAuth('account_a'));
      await issueToken();
      await wait(10 * PUBLIC_HOME_TIMEOUT_MS);
      expect(requests).toHaveLength(0);
      expect(usePublicHomeStore.getState()).toMatchObject({ owned: false, fallback: false });
      // After sign-out the guest gets one new read.
      act(() => publishAuth());
      await wait(0);
      expect(requests).toHaveLength(1);
      await requests[0]!.respond(publicHome());
      expect(courseIds()).toEqual(['course_live']);
    });

    it('drops the early read when the visitor turns out to be signed in', async () => {
      prefetchPublicDocument(HOME);
      firebase.auth.currentUser = { uid: 'account_a' } as User;
      await mount();
      await issueToken();
      await wait(10 * PUBLIC_HOME_TIMEOUT_MS);
      expect(requests).toHaveLength(0);
    });

    it('drops the early read when the visitor is not on the home page', async () => {
      prefetchPublicDocument(HOME);
      await mount('/instructor');
      await issueToken();
      expect(requests).toHaveLength(0);
    });

    it('replaces an outdated early read instead of adding a second one', async () => {
      prefetchPublicDocument(HOME);
      await wait(10_001);
      await mount();
      await issueToken();
      expect(requests).toHaveLength(1);
    });

    it('keeps one read at a time after a reconnect and ignores the older answer', async () => {
      await mount();
      await issueToken();
      await act(async () => void window.dispatchEvent(new Event('online')));
      await wait(0);
      expect(requests.map(({ signal }) => signal.aborted)).toEqual([true, false]);
      await requests[1]!.respond(publicHome({ revision: 5 }));
      await requests[0]!.respond(
        publicHome({ revision: 4, courses: [publicHomeCourse('course_old')] })
      );
      expect(courseIds()).toEqual(['course_live']);
      expect(callableReads()).toBe(0);
    });
  });

  describe('first read over REST', () => {
    const document = (home: PublicHome) => ({ exists: true, data: home });
    const quiet = vi.fn();
    beforeEach(() => {
      quiet.mockReset();
      vi.stubGlobal('requestIdleCallback', (run: () => void) => quiet.mockImplementation(run));
      vi.stubGlobal('cancelIdleCallback', () => quiet.mockReset());
    });
    afterEach(() => {
      cleanup();
      vi.unstubAllGlobals();
    });

    it('shows the catalogue at once and subscribes only when the page is quiet', async () => {
      firebase.rest.mockResolvedValue(document(publicHome()));
      await mount();
      expect(firebase.rest).toHaveBeenCalledExactlyOnceWith(HOME, expect.any(AbortSignal));
      expect(courseIds()).toEqual(['course_live']);
      expect(useCourseEnrollmentStore.getState().catalogStatus).toBe('ready');
      expect(usePublicHomeStore.getState().answered).toBe(true);
      expect(homeWatchers()).toHaveLength(0);
      act(() => void quiet());
      await settle();
      expect(homeWatchers()).toHaveLength(1);
      answer(publicHome({ revision: 2, courses: [publicHomeCourse('course_new')] }));
      expect(courseIds()).toEqual(['course_new']);
      expect(callableReads()).toBe(0);
    });

    it('uses the callables when the document does not exist', async () => {
      firebase.rest.mockResolvedValue({ exists: false });
      await mount();
      await waitFor(() => expect(callables.courses).toHaveBeenCalledTimes(1));
      expect(usePublicHomeStore.getState().fallback).toBe(true);
      expect(homeWatchers()).toHaveLength(0);
    });

    it('leaves the decision to the listener when the request fails', async () => {
      await mount();
      expect(homeWatchers()).toHaveLength(1);
      expect(callableReads()).toBe(0);
      answer(publicHome());
      expect(courseIds()).toEqual(['course_live']);
    });

    it('ignores an answer that arrives after sign-in', async () => {
      let resolve!: (value: unknown) => void;
      firebase.rest.mockReturnValue(new Promise((done) => (resolve = done)));
      await mount();
      act(() => publishAuth('account_a'));
      await act(async () => resolve(document(publicHome())));
      expect(courseIds()).toEqual([]);
      expect(homeWatchers()).toHaveLength(0);
    });

    it('cancels the quiet subscription on sign-in', async () => {
      firebase.rest.mockResolvedValue(document(publicHome()));
      await mount();
      act(() => publishAuth('account_a'));
      act(() => void quiet());
      await settle();
      expect(homeWatchers()).toHaveLength(0);
    });
  });

  describe('course details', () => {
    const texts = { description: 'Full text', benefits: ['Small group'] };
    const document = {
      schemaVersion: 1,
      revision: 1,
      updatedAt: { seconds: 1, nanoseconds: 0 },
      courseId: 'course_live',
      courseRevision: 1,
      ...texts,
      days: [{ dayOrder: 1, ...publicHomeCourse('course_live').firstDay }],
    };
    const open = (id: string | null = 'course_live') =>
      renderHook(({ courseId }) => usePublicHomeCourseDetails(courseId, 1), {
        initialProps: { courseId: id ?? undefined } as { courseId?: string },
      });

    it('reads one document, and only when a card is opened', async () => {
      usePublicHomeStore.setState({ owned: true });
      firebase.getDoc.mockResolvedValue({ data: () => document });
      const { result, rerender } = open(null);
      rerender({ courseId: undefined });
      expect(firebase.getDoc).not.toHaveBeenCalled();
      rerender({ courseId: 'course_live' });
      expect(result.current.state.status).toBe('loading');
      await waitFor(() =>
        expect(result.current.state).toMatchObject({ status: 'ready', details: texts })
      );
      expect(firebase.getDoc).toHaveBeenCalledExactlyOnceWith(`${HOME}/course_details/course_live`);
      expect(callables.courses).not.toHaveBeenCalled();
    });

    it('takes the texts from the callable when the document fails (C9)', async () => {
      usePublicHomeStore.setState({ owned: true });
      firebase.getDoc.mockResolvedValue({ data: () => undefined });
      callables.courses.mockResolvedValue({
        ...callableCatalog,
        items: [{ courseId: 'course_live', presentation: texts }],
      });
      const { result } = open();
      await waitFor(() =>
        expect(result.current.state).toMatchObject({ status: 'ready', details: texts })
      );
      expect(callables.courses).toHaveBeenCalledTimes(1);
    });

    it('offers a retry when both sources fail', async () => {
      usePublicHomeStore.setState({ owned: true });
      firebase.getDoc.mockRejectedValue(new Error('unavailable'));
      callables.courses.mockRejectedValue(new Error('unavailable'));
      const { result } = open();
      await waitFor(() => expect(result.current.state.status).toBe('error'));
      firebase.getDoc.mockResolvedValue({ data: () => document });
      act(() => result.current.retry());
      await waitFor(() => expect(result.current.state.status).toBe('ready'));
    });

    it('still loads the texts of a projected card while the callables take over', async () => {
      usePublicHomeStore.setState({ owned: false, fallback: true });
      useCourseEnrollmentStore.setState({ catalogPage: undefined });
      firebase.getDoc.mockResolvedValue({ data: () => document });
      const { result } = open();
      expect(result.current.state.status).toBe('loading');
      await waitFor(() =>
        expect(result.current.state).toMatchObject({ status: 'ready', details: texts })
      );
    });

    it('reads nothing for a callable card after the switch', () => {
      usePublicHomeStore.setState({ owned: false, fallback: true });
      useCourseEnrollmentStore.setState({
        catalogPage: { scopeKey: 'live', revisions: [null, null], next: null },
      });
      const { result } = open();
      expect(result.current.state.status).toBe('idle');
      expect(firebase.getDoc).not.toHaveBeenCalled();
    });

    it('reads nothing for a card that came from a callable', () => {
      const { result } = open();
      expect(result.current.state.status).toBe('idle');
      expect(firebase.getDoc).not.toHaveBeenCalled();
    });
  });
});
