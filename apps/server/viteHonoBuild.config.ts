import { cpSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Plugin } from 'vite';
import { defineConfig } from 'vite';

import { honoNativeExternals } from './honoExternals';
import { honoServerDedupe, honoServerPlugins } from './viteNodeServer.config';

const serverRoot = fileURLToPath(new URL('.', import.meta.url));
const outDir = path.join(serverRoot, 'dist');
const entry = (file: string) =>
  fileURLToPath(new URL(`./src/router-hono/${file}`, import.meta.url));
const require = createRequire(import.meta.url);

// pdfkit reads its AFM font metrics from `__dirname + '/data'` at runtime
const pdfkitFontsPlugin: Plugin = {
  closeBundle() {
    cpSync(path.join(path.dirname(require.resolve('pdfkit')), 'data'), path.join(outDir, 'data'), {
      recursive: true,
    });
  },
  name: 'lobe-hono-pdfkit-fonts',
};

// The slides kernel is WebAssembly read from disk at runtime (`services/slides/engine.ts`)
const slidesWasmPlugin: Plugin = {
  closeBundle() {
    const file = 'pptx_wasm_bg.wasm';
    const kernel = path.dirname(require.resolve('@betteroffice/pptx'));
    cpSync(path.join(kernel, 'generated', file), path.join(outDir, file));
  },
  name: 'lobe-hono-slides-wasm',
};

const MISSING_TEMPLATE_PREFIX = '\0lobe-spa-template-missing:';

// Generated SPA templates exist only after build:spa:copy; a server build without them still
// succeeds, and shells.ts rejects the page request instead of serving an empty document.
const spaTemplatesPlugin: Plugin = {
  load(id) {
    if (!id.startsWith(MISSING_TEMPLATE_PREFIX)) return;
    return [
      'authHtmlTemplate',
      'desktopHtmlTemplate',
      'mobileHtmlTemplate',
      'shareHtmlTemplate',
      'workbenchHtmlTemplate',
    ]
      .map((name) => `export const ${name} = undefined;`)
      .join('\n');
  },
  name: 'lobe-hono-missing-spa-templates',
  resolveId(source, importer) {
    if (!importer || !source.startsWith('./templates/')) return;
    if (!importer.replaceAll('\\', '/').endsWith('src/libs/spaHtml/shells.ts')) return;
    const file = path.resolve(path.dirname(importer), `${source}.ts`);
    if (existsSync(file)) return;
    return `${MISSING_TEMPLATE_PREFIX}${source.slice('./templates/'.length)}`;
  },
};

export default defineConfig({
  build: {
    emptyOutDir: true,
    minify: false,
    outDir,
    rollupOptions: {
      external: honoNativeExternals,
      input: {
        index: entry('index.ts'),
        standalone: entry('standalone.ts'),
      },
      output: {
        chunkFileNames: 'chunks/[name]-[hash].js',
        entryFileNames: '[name].js',
        format: 'es',
      },
      // @peculiar/x509 imports the reflect-metadata polyfill for tsyringe; rolldown drops that
      // bare side-effect import unless the module is marked as effectful
      treeshake: { moduleSideEffects: [{ sideEffects: true, test: /reflect-metadata/ }] },
    },
    ssr: true,
    target: 'node24',
  },
  // CommonJS dependencies inlined into the ESM bundle still reference __dirname / __filename
  define: { __dirname: 'import.meta.dirname', __filename: 'import.meta.filename' },
  plugins: [spaTemplatesPlugin, ...honoServerPlugins(), pdfkitFontsPlugin, slidesWasmPlugin],
  resolve: {
    dedupe: honoServerDedupe,
  },
  root: serverRoot,
  ssr: {
    noExternal: true,
  },
});
