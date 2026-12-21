import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import {
  createPublicHomeRebuildQueue,
  handlePublicHomeSourceChange,
  rebuildPublicHome,
  type PublicHomeEventSource,
  type PublicHomeReport,
} from './publicHomePublisher';

/** After this the scheduled reconciliation owns the repair, not endless event retries. */
export const PUBLIC_HOME_EVENT_RETRY_MS = 10 * 60_000;

/** One line per run. Counts, sizes and codes only: no names, phones or identifiers. */
function log(severity: 'INFO' | 'WARNING' | 'ERROR', fields: Record<string, unknown>) {
  console.log(JSON.stringify({ severity, job: 'publicHomeProjection', ...fields }));
}

function logReport(report: PublicHomeReport, extra: Record<string, unknown> = {}) {
  const severity =
    report.result === 'withdrawn' || report.excluded?.details_too_large
      ? 'ERROR'
      : report.nearLimit
        ? 'WARNING'
        : 'INFO';
  log(severity, { ...report, ...extra });
}

const errorCode = (error: unknown) => {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return String(code ?? name ?? 'unknown');
};

const queues = new WeakMap<
  Firestore,
  (eventSource: PublicHomeEventSource) => Promise<PublicHomeReport>
>();

function queueFor(firestore: Firestore) {
  let queue = queues.get(firestore);
  if (!queue) {
    queue = createPublicHomeRebuildQueue((eventSource) =>
      rebuildPublicHome(firestore, eventSource, { verify: false })
    );
    queues.set(firestore, queue);
  }
  return queue;
}

export async function handlePublicHomeSourceEvent(
  firestore: Firestore,
  eventSource: PublicHomeEventSource,
  event: {
    readonly time: string;
    readonly data?: { readonly before: DocumentSnapshot; readonly after: DocumentSnapshot };
  }
): Promise<void> {
  const updateTime = event.data?.after.updateTime;
  const eventAt = Date.parse(event.time);
  try {
    const report = await handlePublicHomeSourceChange(
      firestore,
      {
        eventSource,
        before: event.data?.before.data(),
        after: event.data?.after.data(),
        ...(updateTime
          ? { updateTime: { seconds: updateTime.seconds, nanoseconds: updateTime.nanoseconds } }
          : {}),
      },
      queueFor(firestore)
    );
    if (report.result !== 'not_live') logReport(report, { lagMs: Date.now() - eventAt });
  } catch (error) {
    const retry = !(Date.now() - eventAt > PUBLIC_HOME_EVENT_RETRY_MS);
    log('ERROR', { result: 'failed', eventSource, code: errorCode(error), retry });
    if (retry) throw error;
  }
}

export async function reconcilePublicHome(firestore: Firestore): Promise<void> {
  try {
    logReport(await rebuildPublicHome(firestore, 'reconcile', { verify: true }));
  } catch (error) {
    log('ERROR', { result: 'failed', eventSource: 'reconcile', code: errorCode(error) });
    throw error;
  }
}
