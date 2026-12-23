/**
 * CA-PERF-04: guest home load, from navigation to a usable catalogue.
 *
 *   node scripts/homeLoadPerf.mjs --target before=.scratch/perf/before --target after=dist
 *   node scripts/homeLoadPerf.mjs --target staging=https://… --profile mobile --runs 20
 *
 * Build local targets as described in `homeMediaPerf.mjs`. Targets are interleaved, one browser at
 * a time. Every load is reported: a failed one is printed and counted, never dropped silently.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { PROFILES, serveBuild } from './homeMediaPerf.mjs';

/** Runs in the page before any application code. */
function installObservers() {
  const marks = { cls: 0, longTasks: [] };
  window.__loadPerf = marks;
  const observe = (type, callback) =>
    new PerformanceObserver((list) => list.getEntries().forEach(callback)).observe({
      type,
      buffered: true,
    });
  observe('largest-contentful-paint', (entry) => {
    marks.lcp = entry.startTime;
    marks.lcpElement = entry.element?.tagName ?? '?';
  });
  observe('layout-shift', (entry) => {
    if (!entry.hadRecentInput) marks.cls += entry.value;
  });
  observe('longtask', (entry) => marks.longTasks.push([entry.startTime, entry.duration]));
  const opacity = (node) => {
    let value = 1;
    for (let el = node; el && el !== document.body; el = el.parentElement) {
      value *= Number(getComputedStyle(el).opacity);
    }
    return value;
  };
  const poll = () => {
    const title = document.querySelector('.ui-hero [aria-hidden="false"] h2');
    if (!marks.title && title && opacity(title) > 0.1) marks.title = performance.now();
    const media = [...document.querySelectorAll('.ui-hero .z-0 img, .ui-hero .z-0 video')].find(
      (el) => (el.tagName === 'IMG' ? el.complete && el.naturalWidth : true) && opacity(el) > 0.5
    );
    if (!marks.hero && media) marks.hero = performance.now();
    // Cards appear from the cache first; the catalogue is ready when the server confirmed it.
    const card = document.querySelector('#courses-grid article');
    if (!marks.courses && card) marks.courses = performance.now();
    if (!marks.catalogue && card && !document.querySelector('#courses-grid [role="status"]')) {
      marks.catalogue = performance.now();
    }
    if (!(marks.title && marks.hero && marks.catalogue)) requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
}

async function measureLoad(context, url, profile, settleMs) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...profile.network });
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  await page.addInitScript(installObservers);
  const requests = new Map();
  const chunks = [];
  let start;
  cdp.on('Network.requestWillBeSent', ({ requestId, request, type, timestamp }) => {
    start ??= timestamp;
    requests.set(requestId, { url: request.url, type, at: (timestamp - start) * 1000 });
  });
  cdp.on('Network.requestServedFromCache', ({ requestId }) => {
    if (requests.has(requestId)) requests.get(requestId).cached = true;
  });
  cdp.on('Network.dataReceived', ({ requestId, encodedDataLength, timestamp }) => {
    const request = requests.get(requestId);
    if (request && !request.cached) {
      chunks.push({ request, bytes: encodedDataLength, at: (timestamp - start) * 1000 });
    }
  });
  try {
    await page.goto(url, { waitUntil: 'commit' });
    const complete = await page
      .waitForFunction(
        () => window.__loadPerf?.title && window.__loadPerf.hero && window.__loadPerf.catalogue,
        null,
        { timeout: 30_000 }
      )
      .then(
        () => true,
        () => false
      );
    // The title animation ends the LCP; deferred code runs after the catalogue.
    await page.waitForTimeout(settleMs);
    const marks = await page.evaluate(() => ({
      ...window.__loadPerf,
      fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
    }));
    const { metrics } = await cdp.send('Performance.getMetrics');
    const metric = (name) => metrics.find((item) => item.name === name)?.value;
    const isScript = ({ request }) => request.type === 'Script' || /\.js(\?|$)/.test(request.url);
    const isMedia = ({ request }) => ['Image', 'Media', 'Font'].includes(request.type);
    const kib = (filter) =>
      chunks.filter(filter).reduce((sum, chunk) => sum + chunk.bytes, 0) / 1024;
    const until = (time) => (chunk) => chunk.at <= (time ?? Infinity);
    const { longTasks, ...rest } = marks;
    return {
      ...rest,
      complete,
      tbt: longTasks.reduce((sum, [, duration]) => sum + Math.max(0, duration - 50), 0),
      tbtToCatalogue: longTasks
        .filter(([at]) => at <= (marks.catalogue ?? Infinity))
        .reduce((sum, [, duration]) => sum + Math.max(0, duration - 50), 0),
      scriptMs: metric('ScriptDuration') * 1000,
      jsKiBToFcp: kib((chunk) => isScript(chunk) && until(marks.fcp)(chunk)),
      jsKiBToCatalogue: kib((chunk) => isScript(chunk) && until(marks.catalogue)(chunk)),
      jsKiBTotal: kib(isScript),
      kibToFcp: kib(until(marks.fcp)),
      kibToCatalogue: kib(until(marks.catalogue)),
      kibNoMediaToCatalogue: kib((chunk) => !isMedia(chunk) && until(marks.catalogue)(chunk)),
      requestsToCatalogue: [...requests.values()].filter((r) => r.at <= (marks.catalogue ?? 1e9))
        .length,
      requestsTotal: requests.size,
      functionCalls: [...requests.values()].filter((r) => /cloudfunctions\.net/.test(r.url)).length,
    };
  } finally {
    await page.close();
  }
}

const percentile = (values, share) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)];
};
const METRICS = `fcp lcp cls tbt tbtToCatalogue scriptMs title hero courses catalogue jsKiBToFcp
   jsKiBToCatalogue jsKiBTotal kibToFcp kibToCatalogue kibNoMediaToCatalogue requestsToCatalogue
   requestsTotal functionCalls`.split(/\s+/);

const { values } = parseArgs({
  options: {
    target: { type: 'string', multiple: true },
    profile: { type: 'string', default: 'desktop' },
    runs: { type: 'string', default: '5' },
    settle: { type: 'string', default: '3000' },
    out: { type: 'string' },
  },
});
const profile = PROFILES[values.profile];
if (!profile || !values.target?.length) throw new Error('Use --target name=dir|url [--profile]');
const targets = [];
for (const target of values.target) {
  const split = target.indexOf('=');
  const source = target.slice(split + 1);
  const server = /^https?:/.test(source) ? undefined : await serveBuild(source);
  targets.push({
    name: target.slice(0, split),
    url: server?.url ?? source,
    server,
    cold: [],
    warm: [],
    failures: [],
  });
}
const browser = await chromium.launch();
try {
  for (let run = 0; run < Number(values.runs); run++) {
    for (const target of run % 2 ? targets.toReversed() : targets) {
      const context = await browser.newContext(profile.context);
      for (const scenario of ['cold', 'warm']) {
        try {
          const load = await measureLoad(context, target.url, profile, Number(values.settle));
          target[scenario].push(load);
          if (!load.complete) target.failures.push(`${scenario} ${run + 1}: incomplete`);
        } catch (error) {
          target.failures.push(`${scenario} ${run + 1}: ${error.message.split('\n')[0]}`);
        }
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  await Promise.all(targets.map((target) => target.server?.close()));
}
const report = {};
for (const { name, cold, warm, failures } of targets) {
  for (const [scenario, loads] of Object.entries({ cold, warm })) {
    const summary = {};
    for (const metric of METRICS) {
      const samples = loads.map((load) => load[metric]);
      const digits = metric === 'cls' ? 4 : 0;
      summary[metric] = [0.5, 0.75, 0.95]
        .map((share) => percentile(samples, share)?.toFixed(digits) ?? '-')
        .concat(`n=${samples.filter(Number.isFinite).length}`)
        .join(' / ');
    }
    report[`${name} ${scenario}`] = summary;
    console.log(`\n${values.profile} | ${name} | ${scenario} | p50 / p75 / p95`);
    for (const [metric, value] of Object.entries(summary)) console.log(`  ${metric}: ${value}`);
  }
  console.log(
    `  ${name}, incomplete or failed loads: ${failures.length ? failures.join('; ') : 0}`
  );
}
if (values.out) {
  mkdirSync(dirname(values.out), { recursive: true });
  const raw = targets.map(({ name, cold, warm, failures }) => ({ name, cold, warm, failures }));
  writeFileSync(
    values.out,
    `${JSON.stringify({ profile: values.profile, report, raw }, null, 2)}\n`
  );
}
