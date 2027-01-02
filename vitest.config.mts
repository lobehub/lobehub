import { dirname, join, resolve } from 'node:path';

import tsconfigPaths from 'vite-tsconfig-paths';
import { defineConfig } from 'vitest/config';

import { canvasRuntime } from './plugins/vite/canvasRuntime';
import { stylexPlugin, stylexTokenModules } from './plugins/vite/stylex';
import { DurationShardSequencer } from './tests/ci/shardByDuration';

if (process.env.NODE_ENV === 'production') {
  Reflect.set(process.env, 'NODE_ENV', 'test');
}

const alias = {
  // Downstream workspaces sometimes pnpm-override @lobechat/business-* packages to
  // internal implementations whose source files import alias paths that only exist
  // in the outer workspace, causing vite import-analysis to fail when running tests
  // from this repo. Pin the package to the local stub so tests here stay hermetic.
  '@lobechat/business-model-runtime': resolve(
    __dirname,
    './packages/business/model-runtime/src/index.ts',
  ),
  '@lobechat/business-model-bank/model-config': resolve(
    __dirname,
    './packages/business/model-bank/src/model-config.ts',
  ),
  '@lobechat/business-model-bank': resolve(
    __dirname,
    './packages/business/model-bank/src/index.ts',
  ),
  '@emoji-mart/data': resolve(__dirname, './tests/mocks/emojiMartData.mjs'),
  '@emoji-mart/react': resolve(__dirname, './tests/mocks/emojiMartReact.mjs'),
  '@/utils/client/switchLang': resolve(__dirname, './src/utils/client/switchLang'),
  '@/const/locale': resolve(__dirname, './src/const/locale'),
  // TODO: after refactor the errorResponse, we can remove it
  '@/utils/errorResponse': resolve(__dirname, './src/utils/errorResponse'),
  '@/utils/unzipFile': resolve(__dirname, './src/utils/unzipFile'),
  // apps/auth sits outside the root tsconfig's include, so its files get no path
  // mapping from tsconfigPaths — pin the one server util its worker shares.
  '@/server/utils/serializeForHtml': resolve(__dirname, './apps/server/src/utils/serializeForHtml'),
  '@/utils/identifier': resolve(__dirname, './src/utils/identifier'),
  '@/utils/electron': resolve(__dirname, './src/utils/electron'),
  '@/utils/markdownToTxt': resolve(__dirname, './src/utils/markdownToTxt'),
  '@/utils/sanitizeFileName': resolve(__dirname, './src/utils/sanitizeFileName'),
  // Workspace store lives in the cloud repo; submodule-only tests get a stub
  // that reports no active workspace so workspace-aware nav helpers behave
  // like plain react-router.
  '@/store/workspace': resolve(__dirname, './tests/mocks/storeWorkspace.ts'),
  '~base-ui-stubs': resolve(__dirname, './tests/mocks/baseUiStubs.tsx'),
  '~test-utils': resolve(__dirname, './tests/utils.tsx'),
  'lru_map': resolve(__dirname, './tests/mocks/lru_map'),
};

const exclude = [
  '**/node_modules/**',
  '**/.*/**',
  '**/dist/**',
  '**/build/**',
  '**/tmp/**',
  '**/temp/**',
  '**/docs/**',
  '**/locales/**',
  '**/public/**',
  '**/apps/desktop/**',
  '**/apps/mobile/**',
  '**/apps/cli/**',
  '**/packages/**',
  '**/e2e/**',
  // Opt-in local verification tooling, not app/server CI unit tests.
  // Run with `bun run stylex:verify:test` instead.
  '**/scripts/stylexMigration/verification/**',
];

export default defineConfig({
  define: {
    __CI__: process.env.CI === 'true' ? 'true' : 'false',
    __DEV__: process.env.NODE_ENV !== 'production' ? 'true' : 'false',
    __ELECTRON__: 'false',
    __MOBILE__: 'false',
    __TEST__: 'true',
  },
  optimizeDeps: {
    exclude: ['crypto', 'util', 'tty'],
  },
  plugins: [
    canvasRuntime(),
    stylexPlugin(),
    tsconfigPaths({ projects: ['.', './apps/auth', './apps/share', './apps/workbench'] }),
    // Let `.md` imports resolve to their raw text content so Rollup/Vitest
    // doesn't try to parse Markdown as JavaScript.
    {
      name: 'raw-md',
      transform(_, id) {
        if (id.endsWith('.md')) return { code: 'export default ""', map: null };
      },
    },
    /**
     * @lobehub/fluent-emoji@4.0.0 ships `es/FluentEmoji/style.js` but its `es/FluentEmoji/index.js`
     * imports `./style/index.js` which doesn't exist.
     *
     * In app bundlers this can be tolerated/rewritten, but Vite/Vitest resolves it strictly and
     * fails the whole test run. Redirect it to the real file.
     */
    /**
     * base-ui components resolve their motion implementation through
     * `@lobehub/ui`'s internal MotionProvider module via relative imports, and
     * its hook throws without the app-level ConfigProvider. Redirect that one
     * module to a static stub so real base-ui components render in tests
     * without per-file mocks. The module has no package subpath export, so an
     * alias/vi.mock on a specifier cannot intercept it — only resolveId can.
     */
    {
      enforce: 'pre',
      name: 'stub-lobehub-ui-motion-provider',
      resolveId(id, importer) {
        if (!importer || !importer.includes('/@lobehub/ui/')) return null;
        if (id.endsWith('/MotionProvider/index.mjs') || id.endsWith('/MotionProvider/index.js'))
          return resolve(__dirname, './tests/mocks/lobehubUiMotionProvider.tsx');
        return null;
      },
    },
    {
      enforce: 'pre',
      name: 'fix-lobehub-fluent-emoji-style-import',
      resolveId(id, importer) {
        if (!importer) return null;

        const isFluentEmojiEntry =
          importer.endsWith('/@lobehub/fluent-emoji/es/FluentEmoji/index.js') ||
          importer.includes('/@lobehub/fluent-emoji/es/FluentEmoji/index.js?');

        const isMissingStyleIndex =
          id === './style/index.js' ||
          id.endsWith('/@lobehub/fluent-emoji/es/FluentEmoji/style/index.js') ||
          id.endsWith('/@lobehub/fluent-emoji/es/FluentEmoji/style/index.js?') ||
          id.endsWith('/FluentEmoji/style/index.js') ||
          id.endsWith('/FluentEmoji/style/index.js?');

        if (isFluentEmojiEntry && isMissingStyleIndex)
          return resolve(dirname(importer), 'style.js');

        return null;
      },
    },
  ],
  resolve: {
    alias,
    // `packages/const` can resolve this package through a second physical copy, which
    // breaks identity assertions (`icon === SiGithub`). Force a single copy.
    dedupe: ['@icons-pack/react-simple-icons'],
  },
  test: {
    alias,
    coverage: {
      exclude: [
        // https://github.com/lobehub/lobe-chat/pull/7265
        // Vitest 4+ ships an empty `coverageConfigDefaults.exclude`; keep the previous
        // default exclusions explicitly so the coverage set does not silently grow.
        '**/node_modules/**',
        '**/dist/**',
        '**/cypress/**',
        '**/.{idea,git,cache,output,temp}/**',
        '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
        '__mocks__/**',
        '**/packages/**',
        // just ignore the migration code
        // we will use pglite in the future
        // so the coverage of this file is not important
        'src/utils/fetch/fetchEventSource/*.ts',
      ],
      provider: 'v8',
      reporter: ['text', 'json', 'lcov', 'text-summary'],
      reportsDirectory: './coverage/app',
    },
    environment: 'happy-dom',
    exclude,
    // Worker threads start faster than the default forked processes: a third of
    // the files of each project ran ~30% (app) and ~20% (server) faster on the
    // CI runners, with the same results. `isolate: false` was faster still but
    // broke 255 server files, and `vmThreads` crashed a worker. The `server`
    // project overrides this with `forks`; see there.
    pool: 'threads',
    // Vitest 4 removed `environmentMatchGlobs`; split the run into an `app`
    // (happy-dom) and a `server` (node) project instead. The server project
    // matters because `apps/server` is backend code: forcing Node keeps
    // `typeof window` undefined so the t3-env server/client guard reads server
    // config instead of throwing "server-side environment variable on the
    // client". Per-file `// @vitest-environment` directives still win.
    projects: [
      {
        extends: true,
        test: {
          name: 'app',
          exclude: [...exclude, '**/apps/server/**'],
          setupFiles: join(__dirname, './tests/setup.ts'),
        },
      },
      {
        extends: true,
        test: {
          name: 'server',
          environment: 'node',
          // Server tests boot PGlite (Postgres compiled to WebAssembly) in every
          // worker. With worker threads, all workers share one process, and V8
          // intermittently aborts the whole run while freeing a worker's Wasm
          // code (`Check failed: jit_page...` in
          // `ThreadIsolation::UnregisterWasmAllocation`). Forked processes keep
          // each worker's Wasm in its own process.
          pool: 'forks',
          include: ['**/apps/server/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
          // The app setup prepares a browser (jest-dom, IndexedDB, storage,
          // React stubs) that server tests never use; theirs is much lighter.
          setupFiles: join(__dirname, './tests/setup.server.ts'),
        },
      },
    ],
    /**
     * `@lobehub/ui` is inlined below, so without prebundling every test file
     * re-transforms and re-evaluates its whole ESM graph (~5s collect per file,
     * the bulk of the suite's runtime). Prebundling it once with the dep optimizer
     * (Rolldown in Vite 8) lets all workers share the cached chunk. The resolveId
     * hacks from `plugins` are mirrored as Rolldown plugins because dep
     * optimization bypasses Vite plugins.
     */
    deps: {
      optimizer: {
        client: {
          enabled: true,
          rolldownOptions: {
            // Dep optimization bypasses Vite plugins, so mirror the resolveId hacks here.
            plugins: [
              {
                name: 'stub-lobehub-ui-motion-provider',
                resolveId(source: string, importer: string | undefined) {
                  if (
                    /MotionProvider\/index\.m?js$/.test(source) &&
                    importer?.includes('/@lobehub/ui/')
                  ) {
                    return resolve(__dirname, './tests/mocks/lobehubUiMotionProvider.tsx');
                  }
                  if (
                    source === './style/index.js' &&
                    importer?.endsWith('/FluentEmoji/index.js')
                  ) {
                    return resolve(dirname(importer), 'style.js');
                  }
                  return null;
                },
              },
            ],
          },
          // Setting `exclude` here replaces the root optimizeDeps.exclude; the node
          // builtins must stay listed or vite swaps them for browser shims.
          // Vitest itself excludes `react`, which externalizes every `react/*`
          // subpath, but vite only builds a `require()` facade for exact entries,
          // so CJS deps in the chunk (re-resizable) need the jsx runtimes listed.
          exclude: [
            'crypto',
            // VFile needs Node's cwd() while Markdown runs in happy-dom.
            'process',
            'node:process',
            'util',
            'tty',
            'react/jsx-runtime',
            'react/jsx-dev-runtime',
            ...stylexTokenModules,
          ],
          // Every imported subpath must be prebundled together: a subpath left to
          // vite-node loads a second copy of the library whose MotionProvider /
          // modal-stack contexts don't match the chunk's
          include: [
            '@lobehub/ui',
            '@lobehub/ui/icons',
            '@lobehub/ui/mobile',
            '@lobehub/ui/chat',
            '@lobehub/ui/awesome',
            '@lobehub/ui/brand',
            '@lobehub/ui/mdx',
            '@lobehub/fluent-emoji',
            'motion',
            'motion/react',
            // Imported by the global setup in every test file; one prebundled chunk loads much faster.
            '@testing-library/jest-dom',
          ],
        },
      },
    },
    globals: true,
    server: {
      deps: {
        inline: [
          // deps.optimizer only prebundles inlined packages.
          '@testing-library/jest-dom',
          'vitest-canvas-mock',
          /@emoji-mart/,
          'emoji-mart',
          '@lobehub/ui',
          '@lobehub/fluent-emoji',
          '@pierre/diffs',
          '@pierre/diffs/react',
          'lru_map',
          'lexical',
          /@lexical\//,
          /@lobehub\//,
        ],
      },
    },
    // CI shards split by recorded duration when VITEST_SHARD_DURATIONS is set;
    // otherwise this is Vitest's default count-based split.
    sequence: { sequencer: DurationShardSequencer },
    // Migrates PGlite once per run so each DB test file restores a snapshot.
    globalSetup: join(__dirname, './packages/database/tests/pgliteSnapshot.globalSetup.ts'),
  },
});
