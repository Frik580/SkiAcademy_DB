/** Publication limits. Firestore itself stops at 1 MiB per document. */
export const PUBLIC_HOME_WARNING_BYTES = 100 * 1024;
export const PUBLIC_HOME_LIMIT_BYTES = 400 * 1024;
/** Fifty details of this size still fit one 10 MiB publish transaction. */
export const PUBLIC_HOME_DETAILS_LIMIT_BYTES = 150 * 1024;

const stringBytes = (value: string) => Buffer.byteLength(value, 'utf8') + 1;

function valueBytes(value: unknown): number {
  if (value === null || typeof value === 'boolean') return 1;
  if (typeof value === 'number') return 8;
  if (typeof value === 'string') return stringBytes(value);
  if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + valueBytes(item), 0);
  if (typeof value === 'object') {
    return Object.entries(value).reduce(
      (sum, [key, item]) => sum + stringBytes(key) + valueBytes(item),
      32
    );
  }
  throw new TypeError(`Unsupported public home value: ${typeof value}`);
}

/** Stored size by the documented Firestore formula, counting UTF-8 bytes. */
export function firestoreDocumentBytes(path: string, data: Record<string, unknown>): number {
  const name = path.split('/').reduce((sum, segment) => sum + stringBytes(segment), 16);
  return name + valueBytes(data);
}
