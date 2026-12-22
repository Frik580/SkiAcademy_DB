/**
 * CA-PERF-03: prepares AVIF/WebP variants of the known design images and hero video posters.
 *
 *   node scripts/generateStaticMedia.mjs           regenerate everything, FFMPEG=<path to ffmpeg>
 *   node scripts/generateStaticMedia.mjs --check   compare sources with the manifest, no writes
 *
 * Files go to public/assets/media, so Hosting serves them under the existing immutable
 * `/assets/**` rule. Their names contain a hash of the source bytes and of the recipe:
 * different content always gets a different URL. Uses `sharp` from functions/ and the
 * Playwright Chromium that the project already has.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUTPUT = join(ROOT, 'public/assets/media');
const MANIFEST = join(ROOT, 'src/lib/staticMediaManifest.json');
const ORIGIN = 'https://storage.yandexcloud.net/carve/';

/** Bump when the encoder settings change: file names must change together with the bytes. */
const RECIPE = { version: 1, widths: [640, 1024, 1920], avif: 58, webp: 76 };

/**
 * Same size, frame rate and duration as the source. H.264 High 4.0 with yuv420p is the one format
 * that every supported browser, including Safari, decodes. The index goes first for streaming.
 */
const VIDEO_ARGS = (
  '-map 0:v:0 -map_metadata -1 -an -c:v libx264 -preset veryslow -profile:v high -level 4.0 ' +
  '-pix_fmt yuv420p -crf 24 -color_primaries bt709 -color_trc bt709 -colorspace bt709 ' +
  '-movflags +faststart'
).split(' ');
/** Videos that get a compressed copy; the others keep the source and only get a poster. */
const COMPRESSED_VIDEOS = ['images/girl.mp4'];

/** Keys are object paths in the carve bucket. A video key means "poster from its first frame". */
const SOURCES = [
  'wall.webp',
  'wall2.webp',
  'wall3.webp',
  'wall4.webp',
  'wall5.webp',
  'wall6.webp',
  'wall7.webp',
  'images/about.jpg',
  'images/group.png',
  'images/girl.mp4',
  'wall2.mp4',
  'wall3.mp4',
  'wall4.mp4',
  'wall5.mp4',
  'level/dark.png',
  'level/light.png',
  'courses/beginners.jpg',
  'courses/carve.jpg',
];

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const etagOf = (response) => (response.headers.get('etag') ?? '').replaceAll('"', '');

async function check() {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const problems = SOURCES.filter((key) => !manifest[key]).map((key) => `${key}: not generated`);
  await Promise.all(
    Object.entries(manifest).map(async ([key, entry]) => {
      const response = await fetch(ORIGIN + key, { method: 'HEAD' });
      if (!response.ok) problems.push(`${key}: source answered ${response.status}`);
      else if (etagOf(response) !== entry.etag) problems.push(`${key}: source content changed`);
    })
  );
  if (problems.length) throw new Error(`Static media is out of date:\n${problems.join('\n')}`);
  console.log(`${Object.keys(manifest).length} sources match the manifest.`);
}

function compressVideo(body) {
  const directory = mkdtempSync(join(tmpdir(), 'carve-video-'));
  try {
    writeFileSync(join(directory, 'in.mp4'), body);
    const paths = [join(directory, 'in.mp4'), join(directory, 'out.mp4')];
    execFileSync(process.env.FFMPEG ?? 'ffmpeg', [
      ...['-v', 'error', '-i', paths[0]],
      ...VIDEO_ARGS,
      paths[1],
    ]);
    return readFileSync(paths[1]);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

/** First frame of an MP4 as PNG, decoded by the browser so colours match the playing video. */
async function firstFrames(videos) {
  const { chromium } = await import('@playwright/test');
  const server = createServer((request, response) => {
    const body = videos.get(decodeURIComponent(request.url.slice(1)));
    if (!body)
      return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
    response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': body.length });
    response.end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const frames = new Map();
    for (const key of videos.keys()) {
      const dataUrl = await page.evaluate(async (src) => {
        const video = document.createElement('video');
        video.muted = true;
        video.preload = 'auto';
        await new Promise((resolve, reject) => {
          video.onloadeddata = resolve;
          video.onerror = () => reject(new Error(`Cannot decode ${src}`));
          video.src = `/${encodeURIComponent(src)}`;
        });
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0);
        return canvas.toDataURL('image/png');
      }, key);
      frames.set(key, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
    }
    return frames;
  } finally {
    await browser.close();
    server.close();
  }
}

async function generate() {
  const sharp = createRequire(join(ROOT, 'functions/package.json'))('sharp');
  const downloads = new Map(
    await Promise.all(
      SOURCES.map(async (key) => {
        const response = await fetch(ORIGIN + key);
        if (!response.ok) throw new Error(`${key}: source answered ${response.status}`);
        const modified = response.headers.get('last-modified');
        const body = Buffer.from(await response.arrayBuffer());
        return [key, { body, etag: etagOf(response), modified }];
      })
    )
  );
  const frames = await firstFrames(
    new Map([...downloads].filter(([key]) => key.endsWith('.mp4')).map(([k, v]) => [k, v.body]))
  );

  mkdirSync(OUTPUT, { recursive: true });
  const manifest = {};
  const written = new Set();
  for (const key of SOURCES) {
    const { body, etag, modified } = downloads.get(key);
    const input = frames.get(key) ?? body;
    const { width, height } = (await sharp(input).rotate().toBuffer({ resolveWithObject: true }))
      .info;
    const widths = RECIPE.widths.filter((candidate) => candidate < width);
    if (width <= RECIPE.widths.at(-1)) widths.push(width);
    else if (!widths.includes(RECIPE.widths.at(-1))) widths.push(RECIPE.widths.at(-1));
    const stem = basename(key, extname(key)) + (frames.has(key) ? '-poster' : '');
    const hash = sha256(sha256(body) + JSON.stringify(RECIPE)).slice(0, 10);
    const file = `${stem}-${hash}`;
    const bytes = await Promise.all(
      widths.map(async (target) => {
        const resized = await sharp(input)
          .rotate()
          .removeAlpha()
          .resize({ width: target, withoutEnlargement: true })
          .png({ compressionLevel: 1 })
          .toBuffer();
        const [avif, webp] = await Promise.all([
          sharp(resized).avif({ quality: RECIPE.avif, effort: 5 }).toBuffer(),
          sharp(resized).webp({ quality: RECIPE.webp, effort: 6 }).toBuffer(),
        ]);
        for (const [format, data] of Object.entries({ avif, webp })) {
          const name = `${file}-${target}.${format}`;
          writeFileSync(join(OUTPUT, name), data);
          written.add(name);
        }
        return { width: target, avif: avif.length, webp: webp.length };
      })
    );
    manifest[key] = { file, width, height, widths, etag, modified };
    if (COMPRESSED_VIDEOS.includes(key)) {
      const data = compressVideo(body);
      const name = `${basename(key, '.mp4')}-${sha256(data).slice(0, 10)}.mp4`;
      writeFileSync(join(OUTPUT, name), data);
      written.add(name);
      manifest[key].video = name;
      console.log(`${key}: ${body.length} -> ${data.length} bytes`);
    }
    const kib = (value) => `${(value / 1024).toFixed(0)}K`;
    console.log(
      `| ${key} | ${width}x${height} | ${kib(body.length)} | ` +
        bytes.map((b) => `${b.width}: ${kib(b.avif)} / ${kib(b.webp)}`).join(' | ')
    );
  }
  // Only files with this generator's naming scheme are ours to replace.
  for (const name of readdirSync(OUTPUT)) {
    if (/-[0-9a-f]{10}(-\d+\.(avif|webp)|\.mp4)$/.test(name) && !written.has(name)) {
      rmSync(join(OUTPUT, name));
    }
  }
  const prettier = await import('prettier');
  const options = await prettier.resolveConfig(MANIFEST);
  writeFileSync(
    MANIFEST,
    await prettier.format(JSON.stringify(manifest), { ...options, parser: 'json' })
  );
}

await (process.argv.includes('--check') ? check() : generate());
