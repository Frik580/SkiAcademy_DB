import { beforeEach, describe, expect, it, vi } from 'vitest';

const { calls, step } = vi.hoisted(() => {
  const calls = { order: [] as string[], fail: '' };
  const step = (name: string) => async () => {
    calls.order.push(name);
    if (calls.fail === name) throw new Error(name);
  };
  return { calls, step };
});
vi.mock('../../deploymentProvenanceBootstrap', () => ({}));
vi.mock('../../adminFirestore', () => ({ getAdminFirestore: () => ({}) }));
vi.mock('../../security/scopedClientReads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../security/scopedClientReads')>()),
  invalidateScopedClientDocuments: vi.fn(step('signal')),
}));
vi.mock('./publicHomeEvents', () => ({
  handlePublicHomeSourceEvent: vi.fn(step('publicHome')),
  reconcilePublicHome: vi.fn(step('reconcile')),
}));
import * as functions from '../../index';
import { invalidateScopedClientDocuments } from '../../security/scopedClientReads';
import { handlePublicHomeSourceEvent } from './publicHomeEvents';

const event = {
  id: 'event-1',
  time: '2026-12-21T00:00:00Z',
  data: { before: { data: () => undefined }, after: { data: () => ({ dataScope: 'live' }) } },
} as never;

describe('public home triggers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.order = [];
    calls.fail = '';
  });

  it.each([
    ['syncClientCourseSignal', 'courses'],
    ['syncClientCourseContentSignal', 'course_catalog_content'],
    ['syncClientInstructorSignal', 'instructors'],
  ] as const)('%s keeps its signal first and then rebuilds', async (name, source) => {
    await functions[name].run(event);
    expect(calls.order).toEqual(['signal', 'publicHome']);
    expect(invalidateScopedClientDocuments).toHaveBeenCalledWith(
      {},
      source,
      undefined,
      { dataScope: 'live' },
      'event-1'
    );
    expect(handlePublicHomeSourceEvent).toHaveBeenCalledWith({}, source, event);
  });

  it('retries the event without losing the signal when the rebuild fails', async () => {
    calls.fail = 'publicHome';
    await expect(functions.syncClientCourseSignal.run(event)).rejects.toThrow('publicHome');
    expect(calls.order).toEqual(['signal', 'publicHome']);
  });

  it('leaves private signals alone', async () => {
    await functions.syncClientUserSignal.run(event);
    await functions.syncClientNotificationSignal.run(event);
    await functions.syncClientActivitySignal.run(event);
    expect(calls.order).toEqual(['signal', 'signal', 'signal']);
  });

  it('rebuilds on a rating change and by schedule', async () => {
    await functions.syncPublicHomeInstructorRating.run(event);
    expect(handlePublicHomeSourceEvent).toHaveBeenCalledWith(
      {},
      'instructor_rating_summaries',
      event
    );
    await functions.scheduledReconcilePublicHome.run({ scheduleTime: '' });
    expect(calls.order).toEqual(['publicHome', 'reconcile']);
  });
});
