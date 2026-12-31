// @vitest-environment node
// CA-SEC-08E: everything the page runs or loads itself is named in the CSP of firebase.json.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  LANGUAGE_PRELOAD_SCRIPT,
  languagePreloadPlugin,
} from '../../scripts/languagePreloadPlugin.mjs';

const { hosting } = JSON.parse(readFileSync('firebase.json', 'utf8')) as {
  hosting: { headers: Array<{ headers: Array<{ key: string; value: string }> }> };
};
const policies = hosting.headers
  .flatMap(({ headers }) => headers)
  .filter(({ key }) => key.startsWith('Content-Security-Policy'));
const directives = Object.fromEntries(
  policies[0]!.value.split(';').map((directive) => {
    const [name, ...sources] = directive.trim().split(/\s+/);
    return [name!, sources];
  })
);
const page = readFileSync('index.html', 'utf8').replaceAll('\r\n', '\n');
const hash = (script: string) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`;

describe('content security policy', () => {
  it('has the exact hash of every inline script, and no other', () => {
    const inline = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
      ([, script]) => script!
    );
    expect(inline.length).toBeGreaterThan(0);
    expect(
      directives['script-src']!.filter((source) => source.startsWith("'sha256-")).sort()
    ).toEqual([...inline, LANGUAGE_PRELOAD_SCRIPT].map(hash).sort());
  });

  it('keeps the language preload script the same for every build', () => {
    const { handler } = languagePreloadPlugin().transformIndexHtml;
    const build = (id: string) =>
      handler('', {
        path: '/index.html',
        bundle: Object.fromEntries(
          ['en', 'ru'].map((language) => [
            language,
            {
              type: 'chunk',
              facadeModuleId: `/src/lib/i18n/locales/${language}.home.ts`,
              fileName: `assets/${language}.home-${id}.js`,
            },
          ])
        ),
      });
    expect(build('one')).toEqual([
      {
        tag: 'script',
        injectTo: 'head-prepend',
        attrs: { 'data-en': '/assets/en.home-one.js', 'data-ru': '/assets/ru.home-one.js' },
        children: LANGUAGE_PRELOAD_SCRIPT,
      },
    ]);
    expect(build('two')[0]!.children).toBe(LANGUAGE_PRELOAD_SCRIPT);
  });

  it('has no inline event handlers, which a hash cannot allow', () => {
    expect(page).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
  });

  it('never allows unsafe scripts or every host for scripts and connections', () => {
    for (const name of ['script-src', 'connect-src', 'default-src']) {
      expect(directives[name]).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^('unsafe-.*'|\*|https?:|wss?:)$/)])
      );
    }
  });

  it('allows the weather service', () => {
    const service = readFileSync('src/features/resort-conditions/api/weatherService.ts', 'utf8');
    const { origin } = new URL(/new URL\('(https:[^']+)'\)/.exec(service)![1]!);
    expect(directives['connect-src']).toContain(origin);
  });

  // Enforcement needs Staging acceptance and the owner's permission first.
  it('only reports', () => {
    expect(policies.map(({ key }) => key)).toEqual(['Content-Security-Policy-Report-Only']);
  });
});
