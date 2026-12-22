// CA-OPS-01: post-deploy verification beyond the Deploy Guard gates: the live state must match
// the executed approval, critical smoke must pass and no new error signature may appear during
// an observation window that grows with risk. A check that could not be read is reported as
// INCOMPLETE: it proves neither success nor failure of the release.
import { redact } from './releaseRetry.mjs';
import { PROJECT, SITES, indexKey } from './releasePlanner.mjs';

// Default retention of the _Default log bucket is 30 days. Older logs are gone, and an empty
// answer about them proves nothing.
const LOG_RETENTION_MS = 29 * 24 * 3600000;
export const OBSERVATION_MINUTES = { NONE: 0, STANDARD: 5, ELEVATED: 15, CRITICAL: 30 };

export function verifyAgainstApproval({ snapshot, approval, candidate }) {
  const problems = [];
  for (const [id, op] of Object.entries(approval.operations ?? {})) {
    const live = snapshot.functions[id];
    const expected = op === 'SKIP' ? approval.baseline.functions[id]?.sha : approval.sha;
    if (!live) problems.push(id + ': missing');
    else if (live.sha !== expected || live.dirty !== false)
      problems.push(id + ': commit ' + live.sha + ' != ' + expected);
    else if (op === 'SKIP' && live.revision !== approval.baseline.functions[id].revision)
      problems.push(id + ': skipped Function changed revision');
    else if (op !== 'SKIP' && live.revision === approval.baseline.functions[id]?.revision)
      problems.push(id + ': revision unchanged');
    // A rollback pins traffic and leaves the deployed revision in place.
    else if (op !== 'SKIP' && live.allTrafficOnLatestRevision === false)
      problems.push(id + ': traffic is pinned to another revision');
  }
  if ((approval.phases ?? []).includes('hosting')) {
    const [primary, secondary] = SITES.map((site) => snapshot.hosting.builds[site]);
    const wanted =
      approval.hostingMode === 'sync' ? approval.hostingBuild?.commitSha : approval.sha;
    if (primary?.commitSha !== wanted)
      problems.push('Hosting primary build ' + primary?.commitSha + ' != ' + wanted);
    if (
      !secondary ||
      secondary.commitSha !== primary?.commitSha ||
      secondary.buildTimestamp !== primary?.buildTimestamp
    )
      problems.push('carveacademy not synchronized with primary');
  }
  for (const key of ['firestore', 'storage'])
    if ((approval.phases ?? []).includes(key) && snapshot.rules[key].hash !== candidate.rules[key])
      problems.push(key + ' rules differ from candidate');
  if ((approval.phases ?? []).includes('indexes')) {
    const ready = new Set(
      snapshot.indexes.filter((index) => index.state === 'READY').map((index) => indexKey(index))
    );
    for (const index of approval.indexDelta ?? [])
      if (!ready.has(indexKey(index))) problems.push('index not READY: ' + indexKey(index));
    for (const name of approval.indexDeletes ?? [])
      if (snapshot.indexes.some((index) => index.name === name))
        problems.push('index not deleted: ' + name);
  }
  return problems;
}

// Any HTTP answer is a finding and is never retried. Only a request without an answer is, and if
// it stays unanswered the check is unavailable, not failed.
export async function smoke(origins, fetchImpl = fetch, budget = null) {
  const results = [];
  for (const origin of origins) {
    const request = () => fetchImpl(origin + '/', { cache: 'no-store', redirect: 'follow' });
    try {
      const response = budget
        ? await budget.run('smoke ' + origin, request, { maxAttempts: 3 })
        : await request();
      const type = response.headers.get('content-type') ?? '';
      results.push({
        origin,
        ok: response.ok && type.includes('text/html'),
        status: response.status,
      });
    } catch (error) {
      results.push({
        origin,
        ok: false,
        status: String(error.code ?? redact(error.message)),
        ...(error.transient ? { unavailable: true } : {}),
      });
    }
  }
  return results;
}

const signature = (entry) => {
  const text =
    entry.textPayload ??
    entry.jsonPayload?.message ??
    entry.protoPayload?.status?.message ??
    (entry.httpRequest?.status ? 'HTTP ' + entry.httpRequest.status : 'error');
  return (
    (entry.resource?.labels?.service_name ?? '?') +
    ' | ' +
    String(text).split('\n')[0].slice(0, 160)
  );
};

export function errorFilter({ services, from, to }) {
  const parts = [
    'resource.type="cloud_run_revision"',
    '(severity>=ERROR OR httpRequest.status>=500)',
  ];
  if (services?.length)
    parts.push(
      'resource.labels.service_name=(' + services.map((s) => JSON.stringify(s)).join(' OR ') + ')'
    );
  parts.push('timestamp>="' + from + '"', 'timestamp<"' + to + '"');
  return parts.join(' AND ');
}

export function logQuery(writer, { budget, maxPages = 20 } = {}) {
  return async (filter) => {
    const entries = [];
    let pageToken;
    for (let page = 0; page < maxPages; page++) {
      const request = () =>
        writer.post('logging', 'v2/entries:list', {
          resourceNames: ['projects/' + PROJECT],
          filter,
          orderBy: 'timestamp desc',
          pageSize: 1000,
          ...(pageToken ? { pageToken } : {}),
        });
      const body = budget ? await budget.run('Cloud Logging', request) : await request();
      entries.push(...(body?.entries ?? []));
      pageToken = body?.nextPageToken;
      if (!pageToken) return entries;
    }
    // Never conclude PASS from a truncated window.
    throw new Error('error log window exceeds ' + maxPages + ' pages');
  };
}

// New error signatures during the window, compared with an equally long window before release.
// The window runs from releaseStart to `minutes` after observeFrom. A resumed observation reads
// the part that already elapsed from the logs, so it waits only for what is still missing.
// PASS needs a query that covers the whole window. `progress` is updated in place, so that an
// interrupted observation can still report how far it got.
export async function observe({
  query,
  services,
  releaseStart,
  minutes,
  observeFrom,
  progress = {},
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  log = console.log,
}) {
  const start = Date.parse(releaseStart);
  const from = observeFrom === undefined ? now() : Date.parse(observeFrom);
  const end = from + minutes * 60000;
  // Not longer for a late completion: a wider baseline would turn new errors into known ones.
  const length = Math.max(end - start, 60000);
  Object.assign(progress, {
    windowStart: new Date(start).toISOString(),
    windowEnd: new Date(end).toISOString(),
    requiredMinutes: minutes,
    observedMinutes: 0,
    coveredUntil: null,
    successfulQueries: 0,
  });
  const read = async (range) => {
    const entries = await query(errorFilter({ services, ...range }));
    progress.successfulQueries++;
    return entries;
  };
  const finish = (status, fields = {}) => ({ ...progress, status, newErrors: [], ...fields });
  if (now() - start > LOG_RETENTION_MS)
    return finish('INCOMPLETE', { reason: 'logs of the release window are past their retention' });
  try {
    const before = await read({
      from: new Date(start - length).toISOString(),
      to: new Date(start).toISOString(),
    });
    progress.before = before.length;
    const known = new Set(before.map(signature));
    for (;;) {
      const at = now();
      const during = await read({
        from: new Date(start).toISOString(),
        to: new Date(at).toISOString(),
      });
      progress.during = during.length;
      progress.coveredUntil = new Date(at).toISOString();
      progress.observedMinutes = Math.max(0, Math.round((at - from) / 6000) / 10);
      const fresh = [...new Set(during.map(signature))].filter((s) => !known.has(s));
      if (fresh.length)
        return finish('FAIL', { newErrors: [...new Set(fresh.map((s) => redact(s)))] });
      if (at >= end) return finish('PASS');
      log(
        'Observing… ' +
          Math.ceil((end - at) / 60000) +
          ' min left, ' +
          during.length +
          ' known error entries'
      );
      await sleep(Math.min(60000, Math.max(end - now(), 0)));
    }
  } catch (error) {
    return finish('INCOMPLETE', { reason: redact(error.message) });
  }
}
