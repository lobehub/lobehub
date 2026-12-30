import type { Plugin } from 'vite';

const SYNC_INIT = 'init(new WebAssembly.Module(wasmBytes));';
const EXPORTED_CHECK = /(export \{[^}]*)\bisSupportedLanguage\b/;

export const guardHighlighterInit = (code: string) => {
  if (!code.includes(SYNC_INIT) || !EXPORTED_CHECK.test(code)) return;

  return code
    .replace(
      SYNC_INIT,
      `let highlighterReady = true;
try {
  ${SYNC_INIT}
} catch (error) {
  highlighterReady = false;
  console.warn('Syntax highlighting is off in this browser:', error);
}
const isLanguageAvailable = (...args) => highlighterReady && isSupportedLanguage(...args);`,
    )
    .replace(EXPORTED_CHECK, '$1isLanguageAvailable as isSupportedLanguage');
};

/**
 * Keep the app running where the syntax highlighter cannot start.
 *
 * `@pierre/highlights` compiles 180 KB of WebAssembly synchronously when its module
 * loads. Older Chromium (BOOX e-readers, for one) refuses anything above 4 KB on the main
 * thread, so the import throws, and the editor's static import of it takes the whole chat
 * page down (#22112). There is no asynchronous way in: each tokenizer also needs its own
 * synchronous instance.
 *
 * With this, a failed start means "no language is supported": the editor leaves code
 * blocks plain, and `@lobehub/ui` already falls back to plain text when tokenizing throws.
 */
export function highlighterFallback(): Plugin {
  return {
    name: 'lobe-highlighter-fallback',
    transform: {
      filter: { id: /\/@pierre\/highlights\/dist\/default\.js$/ },
      handler(code) {
        const guarded = guardHighlighterInit(code);
        if (!guarded)
          this.error('@pierre/highlights changed its entry; update highlighterFallback');
        return { code: guarded, map: null };
      },
    },
  };
}
