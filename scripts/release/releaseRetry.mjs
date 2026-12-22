// CA-OPS-01: bounded retries for read-only post-deploy checks. Only temporary API and network
// failures are retried, and every retry of a release draws on one budget. When it is spent, the
// check ends as unavailable; the caller must report an incomplete result, never a PASS.
const TRANSIENT_NETWORK_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
]);
const transientStatus = (status) => status === 429 || (status >= 500 && status <= 599);

// Journals and terminals must not receive personal data or credentials from error texts.
export function redact(value, limit = 300) {
  return String(value ?? '')
    .replace(/\b(Bearer\s+)\S+/gi, '$1[secret]')
    .replace(/\b(ya29\.|eyJ|AIza|1\/\/)[\w.\-/]+/g, '[secret]')
    .replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\+?\d[\d\s().-]{8,}\d/g, '[number]')
    .slice(0, limit);
}

// Retry-After header (seconds or HTTP date) or google.rpc.RetryInfo, in milliseconds.
export function retryAfterMs(header, details, now = Date.now()) {
  if (header) {
    const seconds = Number(header);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
    if (ms > 0) return ms;
  }
  const info = (Array.isArray(details) ? details : []).find((d) =>
    d?.['@type']?.endsWith('google.rpc.RetryInfo')
  );
  const seconds = parseFloat(info?.retryDelay);
  return seconds > 0 ? seconds * 1000 : null;
}

// firebase-tools hides the cause: any error that mentions its own quota project becomes "An
// Internal error has occurred" with the default status 500, and the real one stays in
// `original`. The innermost error with an HTTP response therefore decides.
export function classifyReadError(error) {
  const chain = [];
  for (let e = error; e && typeof e === 'object' && !chain.includes(e); e = e.original ?? e.cause)
    chain.push(e);
  const api = chain.findLast((e) => e.apiStatus || e.context?.response?.statusCode);
  if (api) {
    const status = api.apiStatus ?? api.context.response.statusCode;
    const body = api.context?.body?.error;
    const reason = api.apiReason ?? body?.status;
    return {
      transient: transientStatus(status),
      code: 'HTTP ' + status + (reason ? ' ' + reason : ''),
      retryAfterMs: api.retryAfterMs ?? retryAfterMs(null, body?.details),
    };
  }
  const code = chain.map((e) => e.code).findLast((c) => typeof c === 'string');
  if (code) return { transient: TRANSIENT_NETWORK_CODES.has(code), code, retryAfterMs: null };
  const text = chain.map((e) => e.message ?? '').join('\n');
  // The release reader reports its own evidence errors as "... (HTTP 500, attempt 1)".
  const evidence = text.match(/Missing or incomplete evidence .*\((?:HTTP (\d+)|([\w ]+))/);
  if (evidence) {
    const [, status, detail] = evidence;
    return {
      transient: status
        ? transientStatus(Number(status))
        : detail === 'incomplete response' || TRANSIENT_NETWORK_CODES.has(detail),
      code: status ? 'HTTP ' + status : detail,
      retryAfterMs: null,
    };
  }
  if (/Timeout reached/.test(text) || chain.some((e) => /Abort|Timeout/.test(e.name ?? '')))
    return { transient: true, code: 'TIMEOUT', retryAfterMs: null };
  // A gateway error page instead of JSON.
  if (/Unable to parse JSON/.test(text))
    return { transient: true, code: 'INVALID_RESPONSE', retryAfterMs: null };
  return { transient: false, code: null, retryAfterMs: null };
}

export function createRetryBudget({
  retries = 20,
  waitMs = 10 * 60000,
  baseMs = 2000,
  maxDelayMs = 60000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  random = Math.random,
  log = console.log,
} = {}) {
  const stats = { retries: 0, waitedMs: 0, transientErrors: {} };
  const unavailable = (label, found, why) =>
    Object.assign(new Error(label + ' unavailable: ' + found.code + ' (' + why + ')'), {
      code: found.code,
      transient: found.transient,
    });
  return {
    stats,
    async run(label, read, { maxAttempts = Infinity } = {}) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await read();
        } catch (error) {
          const found = classifyReadError(error);
          if (!found.code) throw error;
          if (!found.transient) throw unavailable(label, found, 'not a temporary error');
          stats.transientErrors[found.code] = (stats.transientErrors[found.code] ?? 0) + 1;
          const backoff = Math.min(maxDelayMs, baseMs * 2 ** (attempt - 1));
          const jittered = backoff / 2 + (random() * backoff) / 2;
          // Never earlier than the server asked for.
          const delay = Math.round(
            found.retryAfterMs ? Math.max(found.retryAfterMs + random() * 1000, jittered) : jittered
          );
          if (attempt >= maxAttempts)
            throw unavailable(label, found, 'still failing after ' + attempt + ' attempts');
          if (stats.retries >= retries || stats.waitedMs + delay > waitMs)
            throw unavailable(
              label,
              found,
              'retry budget exhausted: ' +
                stats.retries +
                ' retries, ' +
                Math.round(stats.waitedMs / 1000) +
                ' s waited'
            );
          stats.retries++;
          stats.waitedMs += delay;
          log(
            label +
              ': temporary ' +
              found.code +
              ', retry ' +
              stats.retries +
              '/' +
              retries +
              ' in ' +
              Math.ceil(delay / 1000) +
              ' s'
          );
          await sleep(delay);
        }
      }
    },
  };
}
