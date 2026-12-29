import type { onCall } from 'firebase-functions/v2/https';

/** The longest time Chromium keeps a preflight answer; other browsers apply their own limit. */
const PREFLIGHT_MAX_AGE_SECONDS = 7200;

/**
 * Lets the browser reuse the answer to the CORS preflight of a callable instead of asking before
 * every request. The allowed origins, the admission and the checks of the request itself stay as
 * they are: the answer to a preflight never depends on the user.
 *
 * A proxy and not a wrapper function: the deployment and the tests read the properties of the
 * original callable.
 */
export function withCachedPreflight<T extends ReturnType<typeof onCall>>(callable: T): T {
  return new Proxy(callable, {
    apply(target, thisArg, args: Parameters<T>) {
      const [request, response] = args;
      if (request.method === 'OPTIONS') {
        response.setHeader('Access-Control-Max-Age', String(PREFLIGHT_MAX_AGE_SECONDS));
      }
      return Reflect.apply(target, thisArg, args) as unknown;
    },
  });
}
