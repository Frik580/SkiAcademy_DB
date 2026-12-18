// CA-OPS-01: post-deploy verification beyond the Deploy Guard gates: the live state must match
// the executed approval, critical smoke must pass and no new error signature may appear during
// an observation window that grows with risk.
import { PROJECT, SITES } from './releasePlanner.mjs';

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
  return problems;
}

export async function smoke(origins, fetchImpl = fetch) {
  const results = [];
  for (const origin of origins) {
    try {
      const response = await fetchImpl(origin + '/', { cache: 'no-store', redirect: 'follow' });
      const type = response.headers.get('content-type') ?? '';
      results.push({
        origin,
        ok: response.ok && type.includes('text/html'),
        status: response.status,
      });
    } catch (error) {
      results.push({ origin, ok: false, status: String(error.code ?? error.message) });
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

export function logQuery(writer, maxPages = 20) {
  return async (filter) => {
    const entries = [];
    let pageToken;
    for (let page = 0; page < maxPages; page++) {
      const body = await writer.post('logging', 'v2/entries:list', {
        resourceNames: ['projects/' + PROJECT],
        filter,
        orderBy: 'timestamp desc',
        pageSize: 1000,
        ...(pageToken ? { pageToken } : {}),
      });
      entries.push(...(body.entries ?? []));
      pageToken = body.nextPageToken;
      if (!pageToken) return entries;
    }
    // Never conclude PASS from a truncated window.
    throw new Error('error log window exceeds ' + maxPages + ' pages');
  };
}

// New error signatures during the window, compared with an equally long window before release.
export async function observe({
  query,
  services,
  releaseStart,
  minutes,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  log = console.log,
}) {
  const start = Date.parse(releaseStart);
  const end = now() + minutes * 60000;
  const length = Math.max(end - start, 60000);
  const before = await query(
    errorFilter({
      services,
      from: new Date(start - length).toISOString(),
      to: new Date(start).toISOString(),
    })
  );
  const known = new Set(before.map(signature));
  for (;;) {
    const during = await query(
      errorFilter({
        services,
        from: new Date(start).toISOString(),
        to: new Date(now()).toISOString(),
      })
    );
    const fresh = [...new Set(during.map(signature))].filter((s) => !known.has(s));
    if (fresh.length)
      return { status: 'FAIL', newErrors: fresh, during: during.length, before: before.length };
    if (now() >= end)
      return { status: 'PASS', newErrors: [], during: during.length, before: before.length };
    log(
      'Observing… ' +
        Math.ceil((end - now()) / 60000) +
        ' min left, ' +
        during.length +
        ' known error entries'
    );
    await sleep(Math.min(60000, Math.max(end - now(), 0)));
  }
}
