/**
 * CA-PERF-03: guest home media measurements.
 *
 *   node scripts/homeMediaPerf.mjs --target before=.scratch/perf/before --target after=dist
 *   node scripts/homeMediaPerf.mjs --target staging=https://ski-school-staging.web.app --runs 20
 *
 * `--observe` must be long enough for the title to appear in every load (compare its `n`):
 * otherwise Chrome reports a smaller element, such as the logo, as LCP.
 *
 * A directory target is served locally with the Hosting cache headers; `/api/img` is forwarded to
 * Staging Hosting, so both builds use the real optimizer. The application refuses to start on
 * localhost with the production project, so build local targets with `--mode staging`,
 * `VITE_PUBLIC_HOME_READ_MODEL=true` and an empty App Check key. Runs of several targets are
 * interleaved, one browser at a time, so that drift of the network affects them equally.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants } from 'node:zlib';
import { chromium } from '@playwright/test';

const IMAGE_PROXY_ORIGIN = 'https://ski-school-staging.web.app';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.avif': 'image/avif',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
};
export const PROFILES = {
  desktop: {
    context: { viewport: { width: 1440, height: 900 } },
    network: { latency: 40, downloadThroughput: 2_500_000, uploadThroughput: 1_250_000 },
    cpu: 1,
  },
  mobile: {
    context: {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    },
    network: { latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750 },
    cpu: 4,
  },
};

export async function serveBuild(directory) {
  const root = resolve(directory);
  const compressed = new Map();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/api/img') {
      try {
        const upstream = await fetch(IMAGE_PROXY_ORIGIN + request.url);
        response.writeHead(upstream.status, {
          'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
          'cache-control': upstream.headers.get('cache-control') ?? 'no-store',
        });
        response.end(Buffer.from(await upstream.arrayBuffer()));
      } catch {
        response.writeHead(502).end();
      }
      return;
    }
    let file = join(root, decodeURIComponent(url.pathname));
    const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile();
    if (!file.startsWith(root + sep) || !isFile(file)) file = join(root, 'index.html');
    const type = MIME[extname(file)] ?? 'application/octet-stream';
    let body = readFileSync(file);
    const headers = {
      'content-type': type,
      'cache-control': url.pathname.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache, no-store, must-revalidate',
    };
    if (/text|json|svg/.test(type)) {
      if (!compressed.has(file)) {
        compressed.set(
          file,
          brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
        );
      }
      body = compressed.get(file);
      headers['content-encoding'] = 'br';
    }
    // Safari plays only from servers with byte ranges; Hosting supports them too.
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (type === 'video/mp4') headers['accept-ranges'] = 'bytes';
    if (range && type === 'video/mp4') {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : Infinity, body.length - 1);
      headers['content-range'] = `bytes ${start}-${end}/${body.length}`;
      response.writeHead(206, headers).end(body.subarray(start, end + 1));
      return;
    }
    response.writeHead(200, headers).end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise((done) => server.close(done)),
  };
}

/** Runs in the page before any application code. */
function installObservers() {
  const marks = { cls: 0, lcp: 0 };
  window.__mediaPerf = marks;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      marks.lcp = entry.startTime;
      marks.lcpElement = `${entry.element?.tagName ?? '?'} ${(entry.url || entry.element?.textContent || '').slice(0, 90)}`;
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) marks.cls += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
  document.addEventListener(
    'playing',
    (event) => {
      if (event.target.closest?.('.ui-hero')) marks.videoPlaying ??= performance.now();
    },
    true
  );
  const opacity = (node) => {
    let value = 1;
    for (let el = node; el && !el.classList.contains('ui-hero'); el = el.parentElement) {
      value *= Number(getComputedStyle(el).opacity);
    }
    return value;
  };
  const poll = () => {
    const hero = document.querySelector('.ui-hero');
    if (hero) {
      if (!marks.cta && hero.querySelector('.hero-cta')) marks.cta = performance.now();
      if (!marks.title) {
        const title = hero.querySelector('[aria-hidden="false"] h2');
        if (title && opacity(title) > 0.1) marks.title = performance.now();
      }
      if (!marks.visual) {
        const media = [...hero.querySelectorAll('.z-0 img, .z-0 video')].find(
          (el) =>
            (el.tagName === 'IMG' ? el.complete && el.naturalWidth : true) && opacity(el) > 0.5
        );
        if (media) {
          marks.visual = performance.now();
          marks.visualElement = media.currentSrc;
        }
      }
    }
    if (!(marks.title && marks.visual && marks.cta)) requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
}

async function measureLoad(context, url, profile, observeMs) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...profile.network });
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  await page.addInitScript(installObservers);
  const requests = new Map();
  cdp.on('Network.requestWillBeSent', ({ requestId, request, type }) =>
    requests.set(requestId, { url: request.url, type, bytes: 0, cached: false })
  );
  cdp.on('Network.requestServedFromCache', ({ requestId }) => {
    if (requests.has(requestId)) requests.get(requestId).cached = true;
  });
  // Streaming bytes, so an unfinished video is counted too.
  cdp.on('Network.dataReceived', ({ requestId, encodedDataLength }) => {
    if (requests.has(requestId)) requests.get(requestId).bytes += encodedDataLength;
  });
  await page.goto(url, { waitUntil: 'commit' });
  await page
    .waitForFunction(() => window.__mediaPerf?.videoPlaying && window.__mediaPerf.visual, null, {
      timeout: observeMs,
    })
    .catch(() => {});
  await page.waitForTimeout(800);
  const result = await page.evaluate(() => {
    const heroUrls = new Set(
      [...document.querySelectorAll('.ui-hero .z-0 img, .ui-hero .z-0 video')].map(
        (element) => element.currentSrc
      )
    );
    const heroResource = performance
      .getEntriesByType('resource')
      .find((entry) => heroUrls.has(entry.name));
    const main = performance.getEntriesByName(window.__mediaPerf.visualElement ?? '')[0];
    return {
      ...window.__mediaPerf,
      fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
      heroStart: heroResource?.startTime,
      mainMediaLoad: main?.responseEnd ? main.responseEnd - main.startTime : undefined,
    };
  });
  const media = [...requests.values()].filter(
    ({ url: name, type }) => type === 'Image' || type === 'Media' || /\/api\/img/.test(name)
  );
  const bytes = (items) => items.reduce((sum, item) => sum + (item.cached ? 0 : item.bytes), 0);
  const apiImg = media.filter((item) => item.url.includes('/api/img'));
  await page.close();
  return {
    ...result,
    imageKiB: bytes(media.filter((item) => !/\.mp4/.test(item.url))) / 1024,
    videoKiB: bytes(media.filter((item) => /\.mp4/.test(item.url))) / 1024,
    apiImg: apiImg.filter((item) => !item.cached).length,
    functionCalls: [...requests.values()].filter((item) => /cloudfunctions\.net/.test(item.url))
      .length,
    mediaUrls: media.map((item) => item.url.slice(0, 160)),
  };
}

const percentile = (values, share) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)];
};
const METRICS = [
  'fcp',
  'title',
  'cta',
  'lcp',
  'cls',
  'heroStart',
  'visual',
  'mainMediaLoad',
  'videoPlaying',
  'imageKiB',
  'videoKiB',
  'apiImg',
  'functionCalls',
];

async function main() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string', multiple: true },
      profile: { type: 'string', default: 'desktop' },
      runs: { type: 'string', default: '5' },
      observe: { type: 'string', default: '9000' },
      'reduced-motion': { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const profile = PROFILES[values.profile];
  if (!profile || !values.target?.length) throw new Error('Use --target name=dir|url [--profile]');
  const targets = [];
  for (const target of values.target) {
    const split = target.indexOf('=');
    const name = target.slice(0, split);
    const source = target.slice(split + 1);
    const server = /^https?:/.test(source) ? undefined : await serveBuild(source);
    targets.push({ name, url: server?.url ?? source, server, cold: [], warm: [] });
  }
  const browser = await chromium.launch();
  try {
    for (let run = 0; run < Number(values.runs); run++) {
      // Alternate the order: a machine that slows down must not favour the first target.
      for (const target of run % 2 ? targets.toReversed() : targets) {
        const context = await browser.newContext({
          ...profile.context,
          reducedMotion: values['reduced-motion'] ? 'reduce' : 'no-preference',
        });
        try {
          const cold = await measureLoad(context, target.url, profile, Number(values.observe));
          const warm = await measureLoad(context, target.url, profile, Number(values.observe));
          target.cold.push(cold);
          target.warm.push(warm);
        } catch (error) {
          // One lost connection must not discard the series, but it must stay visible.
          console.log(`${target.name}, run ${run + 1} failed: ${error.message.split('\n')[0]}`);
        }
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await Promise.all(targets.map((target) => target.server?.close()));
  }
  const report = {};
  for (const { name, cold, warm } of targets) {
    for (const [scenario, loads] of Object.entries({ cold, warm })) {
      const summary = Object.fromEntries(
        METRICS.map((metric) => {
          const samples = loads.map((load) => load[metric]);
          const digits = metric === 'cls' ? 4 : 0;
          return [
            metric,
            [0.5, 0.75, 0.95]
              .map((share) => percentile(samples, share)?.toFixed(digits) ?? '-')
              .concat(`n=${samples.filter(Number.isFinite).length}`)
              .join(' / '),
          ];
        })
      );
      report[`${name} ${scenario}`] = summary;
      console.log(`\n${values.profile} | ${name} | ${scenario} | p50 / p75 / p95`);
      for (const [metric, value] of Object.entries(summary)) console.log(`  ${metric}: ${value}`);
      console.log(`  LCP: ${loads.at(-1).lcpElement}`);
    }
  }
  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true });
    const raw = targets.map(({ name, cold, warm }) => ({ name, cold, warm }));
    writeFileSync(
      values.out,
      `${JSON.stringify({ profile: values.profile, report, raw }, null, 2)}\n`
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main();
