import { app } from './firebaseApp';
import { firebaseEmulatorConfig } from './firebaseEmulatorConfig';
import { getWebAppCheckToken } from './webAppCheck';

/**
 * One read of a world-readable document over the Firestore REST API.
 *
 * The first screen needs two small public documents, and the realtime SDK is larger than the whole
 * page. The request carries no user identity: Firestore Rules evaluate it as a guest, and App Check
 * is attached when the build uses it. Never read private data through this module.
 */
export type PublicDocument =
  { readonly exists: true; readonly data: Record<string, unknown> } | { readonly exists: false };

export class PublicDocumentError extends Error {
  constructor(readonly status: number) {
    super(`Public document request failed (${status})`);
    this.name = 'PublicDocumentError';
  }
}

type RestFields = Record<string, unknown>;

/** Firestore keeps nanoseconds, `Date` does not. */
function decodeTimestamp(value: string): { seconds: number; nanoseconds: number } {
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) throw new Error('Unexpected Firestore timestamp');
  const fraction = /\.(\d{1,9})/.exec(value)?.[1] ?? '';
  return {
    seconds: Math.floor(milliseconds / 1000),
    nanoseconds: Number(fraction.padEnd(9, '0')),
  };
}

function decodeValue(value: unknown): unknown {
  const [[type, content] = []] = Object.entries((value ?? {}) as RestFields);
  switch (type) {
    case 'nullValue':
      return null;
    case 'stringValue':
    case 'booleanValue':
      return content;
    case 'integerValue':
    case 'doubleValue':
      return Number(content);
    case 'timestampValue':
      return decodeTimestamp(String(content));
    case 'arrayValue':
      return ((content as { values?: unknown[] }).values ?? []).map(decodeValue);
    case 'mapValue':
      return decodeFields((content as { fields?: RestFields }).fields);
    default:
      // References, bytes and coordinates are not used here; the SDK path handles the document.
      throw new Error(`Unsupported Firestore value: ${type}`);
  }
}

export function decodeFields(fields: RestFields = {}): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, decodeValue(value)])
  );
}

function documentUrl(path: string): string {
  const { useEmulators, host, ports } = firebaseEmulatorConfig;
  const origin = useEmulators
    ? `http://${host}:${ports.firestore}`
    : 'https://firestore.googleapis.com';
  const database = import.meta.env.VITE_FIREBASE_DATABASE_ID || '(default)';
  const { projectId, apiKey } = app.options;
  return (
    `${origin}/v1/projects/${projectId}/databases/${database}/documents/${path}` +
    `?key=${encodeURIComponent(apiKey ?? '')}`
  );
}

const READ_TIMEOUT_MS = 6_000;

/** A request that never answers has to fail, because the callers then use the SDK. */
export async function readPublicDocument(path: string): Promise<PublicDocument> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    return await requestDocument(path, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function requestDocument(path: string, signal: AbortSignal): Promise<PublicDocument> {
  const token = import.meta.env.VITE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY
    ? await getWebAppCheckToken()
    : undefined;
  const response = await fetch(documentUrl(path), {
    // The answer must be the current server state, never a stored copy.
    cache: 'no-store',
    credentials: 'omit',
    signal,
    ...(token ? { headers: { 'X-Firebase-AppCheck': token } } : {}),
  });
  if (response.status === 404) {
    // A missing document has a Firestore error body; anything else is not a Firestore answer.
    const body = (await response.json().catch(() => undefined)) as
      { error?: { status?: string } } | undefined;
    if (body?.error?.status === 'NOT_FOUND') return { exists: false };
    throw new PublicDocumentError(404);
  }
  if (!response.ok) throw new PublicDocumentError(response.status);
  const body = (await response.json()) as { fields?: RestFields };
  return { exists: true, data: decodeFields(body.fields) };
}

const PREFETCH_MAX_AGE_MS = 10_000;
const prefetched = new Map<string, { at: number; request: Promise<PublicDocument> }>();

/** Starts a read before React renders. The result is used once, see `takePublicDocument`. */
export function prefetchPublicDocument(path: string): void {
  const request = readPublicDocument(path);
  // The consumer reports the failure; without a consumer it is not an error.
  request.catch(() => undefined);
  prefetched.set(path, { at: Date.now(), request });
}

export function takePublicDocument(path: string): Promise<PublicDocument> {
  const early = prefetched.get(path);
  prefetched.delete(path);
  return early && Date.now() - early.at < PREFETCH_MAX_AGE_MS
    ? early.request
    : readPublicDocument(path);
}
