/**
 * The page needs one of two language chunks, and which one is known only in the browser. This small
 * script requests the right chunk together with the entry instead of after it.
 */
export function languagePreloadPlugin() {
  let base = '/';
  return {
    name: 'language-preload',
    apply: 'build',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, { path, bundle }) {
        // Browser fixture pages bring their own texts.
        if (path !== '/index.html') return [];
        const files = Object.fromEntries(
          Object.values(bundle ?? {}).flatMap((chunk) => {
            const language = /src\/lib\/i18n\/locales\/(en|ru)\.home\.ts$/.exec(
              (chunk.type === 'chunk' && chunk.facadeModuleId?.replaceAll('\\', '/')) || ''
            )?.[1];
            return language ? [[language, base + chunk.fileName]] : [];
          })
        );
        if (!files.en || !files.ru) throw new Error('Language chunks were not found in the bundle');
        // The same choice as `readInitialUiLanguage`; a wrong guess only costs the preload.
        return [
          {
            tag: 'script',
            injectTo: 'head-prepend',
            children: `(function(){var f=${JSON.stringify(files)},s=null;try{s=localStorage.getItem('alpine_glide_lang')}catch(e){}var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=f[s]||f[/^ru/i.test(navigator.language||'')?'ru':'en'];document.head.appendChild(l)})()`,
          },
        ];
      },
    },
  };
}
