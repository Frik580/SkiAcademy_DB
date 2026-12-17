# CA-LAUNCH-01 — Custom domain carve.academy

Date: 2026-12-17. Project `ski-school-8f3ca`. Hosting site `ski-school-8f3ca` (clone `carveacademy`).

## Status

`CUSTOM_DOMAIN_VERIFIED`.

Infrastructure, HTTPS, redirect, media, Cloud Functions reachability and build provenance were verified by the release agent. Google/email sign-in and the student, instructor and admin cabinets need real credentials: the owner confirmed in chat on 2026-12-17 that they work on `https://carve.academy`. The agent did not exercise them.

## Configuration

| Area | State |
|---|---|
| Registration | RU-CENTER (unchanged) |
| Nameservers | `pola.ns.cloudflare.com`, `yew.ns.cloudflare.com` (Cloudflare Free zone) |
| A `@` | `199.36.158.100`, DNS only |
| TXT `@` | `hosting-site=ski-school-8f3ca`; `_globalsign-domain-verification=…` kept |
| CNAME `www` | `ski-school-8f3ca.web.app`, DNS only |
| DNSSEC | Not enabled (no DS at `.academy` before the NS change) |
| Firebase `carve.academy` | `HOST_ACTIVE`, `OWNERSHIP_ACTIVE`, `CERT_ACTIVE` |
| Firebase `www.carve.academy` | `HOST_ACTIVE`, `OWNERSHIP_ACTIVE`, redirect to `carve.academy` |
| Firebase Auth authorized domains | `carve.academy` added; existing domains kept |
| App | `carve.academy` added to `PRODUCTION_HOSTS` (PR #257) |
| App Check | Not enabled in production: reCAPTCHA Enterprise and App Check APIs are disabled in the project, no production site key exists. Unchanged. |

Cloudflare Proxy must stay off for Firebase Hosting records.

## Acceptance evidence

- Public resolvers 1.1.1.1, 8.8.8.8, 9.9.9.9, 77.88.8.8, 208.67.222.222 return `199.36.158.100`.
- `https://carve.academy/` returns 200 for `Accept-Encoding` `identity`, `gzip`, `br` and `gzip, deflate, br, zstd`.
- `http://carve.academy` and `https://www.carve.academy/<path>` redirect (301) to `https://carve.academy/<path>`.
- `/build-info.json` on `carve.academy`, `ski-school-8f3ca.web.app` and `carveacademy.web.app`: commit `2e787bea`, production, clean, same build time.
- Direct links (`/admin`, `/student`, `/coach`, `/instructor`, `/courses`) return the SPA.
- Browser load: no resource with status >= 400; Cloud Functions read models answer 200 from the `carve.academy` origin; CORS preflight for that origin passes.
- Media on `storage.yandexcloud.net` (video, webp) and `/api/img` answer 200/206.
- Auth config: Google provider and email/password enabled; `carve.academy` authorized.

## Incident: cached 404 on `/`

After the domain was attached, the Firebase CDN kept a cached `404 Site Not Found` for `https://carve.academy/` for the browser `Accept-Encoding` variants (`gzip`, `gzip, deflate, br, zstd`). `curl` without `Accept-Encoding`, `br` alone and `/?x=1` returned 200, because the cache key includes `Vary: accept-encoding`. Clearing the browser cache did not help.

Fix: one Hosting-only `npm run deploy:prod` of the same commit through Deploy Guard (no code change). All four encodings then returned 200. Both Hosting sites were in sync (`Production Hosting Sync: PASS`).

Lesson: after attaching a custom domain, request `/` with a browser `Accept-Encoding` before announcing the domain.

## Not changed

Functions, Firestore/Storage Rules, IAM, Staging, source code.
