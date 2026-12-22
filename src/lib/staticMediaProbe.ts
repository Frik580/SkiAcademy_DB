/**
 * Reads the modification time of a public source file. One byte is requested: the bucket allows
 * cross-origin GET but not HEAD, and Last-Modified is readable without exposing headers.
 */
export async function probeLastModified(url: string): Promise<number | undefined> {
  try {
    const response = await fetch(url, {
      headers: { Range: 'bytes=0-0' },
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(10_000),
    });
    // A server that ignores Range must not send the whole file.
    if (response.status !== 206) void response.body?.cancel();
    const modified = Date.parse(response.headers.get('last-modified') ?? '');
    return response.ok && Number.isFinite(modified) ? modified : undefined;
  } catch {
    return undefined;
  }
}
