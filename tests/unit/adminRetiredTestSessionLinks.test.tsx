import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminRouteContainer } from '../../src/app/routes/AdminRouteContainer';

const { opened } = vi.hoisted(() => ({ opened: vi.fn() }));
vi.mock('../../src/features/admin', () => ({
  loadAdminPanel: async () => ({
    default: function AdminPanelStub() {
      const { search } = useLocation();
      opened(search);
      return <div>admin panel</div>;
    },
  }),
}));
vi.mock('../../src/features/shell', () => ({
  AdminRoute: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../src/app/providers/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}));
vi.mock('../../src/hooks/useInstructorFilters', () => ({
  useInstructorFilters: () => ({ translatedInstructors: [] }),
}));

async function openedUrls(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <AdminRouteContainer />
    </MemoryRouter>
  );
  await screen.findByText('admin panel');
  return [...new Set(opened.mock.calls.map(([search]) => search as string))];
}

describe('links of the retired Test Sessions', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    '/admin?tab=system&testSession=test_old',
    '/admin?tab=finance&account=account_test_01&testSession=test_old',
    '/admin?tab=finance&payment=payment_test_01&testSession=malformed%20id',
    '/admin?testSession=',
  ])('opens System without any old parameter from %s', async (url) => {
    // The panel never sees the old link, so it cannot read a TEST account in LIVE finance.
    expect(await openedUrls(url)).toEqual(['?tab=system']);
  });

  it('leaves ordinary admin links alone', async () => {
    const search = '?tab=finance&account=account_open_01';
    expect(await openedUrls(`/admin${search}`)).toEqual([search]);
  });

  it('keeps the client unable to call or request a Test Session', () => {
    const root = join(process.cwd(), 'src');
    const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.tsx?$/.test(path))
      .filter((path) =>
        /executeTestSessionLifecycle|queryTestSessionReadModels|requestedTestSessionId/.test(
          readFileSync(join(root, path), 'utf8')
        )
      );
    expect(offenders).toEqual([]);
  });
});
