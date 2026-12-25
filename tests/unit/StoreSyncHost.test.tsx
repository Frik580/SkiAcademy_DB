import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../src/features/auth/authStore';
import { useBookingsStore } from '../../src/features/bookings/bookingsStore';
import { useProfileStore } from '../../src/features/profile/profileStore';
import { usePublicHomeStore } from '../../src/features/public-home/publicHomeStore';
import { StoreSyncHost } from '../../src/store/StoreSyncHost';

const loading = vi.hoisted(() => ({
  fails: false,
  quiet: undefined as undefined | (() => void),
}));

vi.mock('../../src/store/StoreSync', () => ({ StoreSync: () => <p>subscriptions</p> }));
vi.mock('../../src/features/auth/sync/useSessionSync', () => ({ useSessionSync: () => undefined }));
vi.mock('../../src/features/public-home/usePublicHomeSync', () => ({
  usePublicHomeSync: () => true,
}));
vi.mock('../../src/features/courses/sync/useCatalogueCourses', () => ({
  useCatalogueCourses: () => undefined,
}));
vi.mock('../../src/lib/whenPageIsQuiet', () => ({
  whenPageIsQuiet: (run: () => void) => {
    loading.quiet = run;
    return () => undefined;
  },
}));
vi.mock('../../src/lib/i18n/uiTranslations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/i18n/uiTranslations')>()),
  loadUiTranslations: async () => {
    if (loading.fails) throw new Error('Failed to fetch dynamically imported module');
  },
}));

async function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <StoreSyncHost />
    </MemoryRouter>
  );
  await settle();
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));
const mounted = () => screen.queryByText('subscriptions') !== null;

beforeEach(() => {
  vi.stubEnv('VITE_PUBLIC_HOME_READ_MODEL', 'true');
  localStorage.clear();
  Object.assign(loading, { fails: false, quiet: undefined });
  usePublicHomeStore.setState({ owned: false, fallback: false, answered: false });
  useAuthStore.setState({ firebaseUser: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('account subscriptions', () => {
  // First, because a successful download is kept for the whole page.
  it('report a failed download and start after a retry', async () => {
    loading.fails = true;
    await open('/cabinet');
    expect(mounted()).toBe(false);
    act(() => useAuthStore.setState({ firebaseUser: { uid: 'account' } as never }));
    await settle();
    expect(useProfileStore.getState()).toMatchObject({
      profileLoading: false,
      profileLoadError: true,
    });
    loading.fails = false;
    act(() =>
      useBookingsStore.setState((state) => ({
        instructorCatalogueRetryNonce: state.instructorCatalogueRetryNonce + 1,
      }))
    );
    await settle();
    expect(mounted()).toBe(true);
  });

  it('wait until the guest home page is complete and quiet', async () => {
    await open('/');
    expect(mounted()).toBe(false);
    act(() => usePublicHomeStore.setState({ answered: true }));
    await settle();
    expect(mounted()).toBe(false);
    await act(async () => loading.quiet?.());
    await settle();
    expect(mounted()).toBe(true);
  });

  it.each(['/cabinet', '/instructor', '/admin'])('start at once on %s', async (path) => {
    await open(path);
    expect(mounted()).toBe(true);
  });

  it('start at once in a browser that had a session', async () => {
    localStorage.setItem('carve:had-session', '1');
    await open('/');
    expect(mounted()).toBe(true);
  });

  it('start at once when the public projection is switched off or unavailable', async () => {
    await open('/');
    act(() => usePublicHomeStore.setState({ fallback: true }));
    await settle();
    expect(mounted()).toBe(true);
  });
});
