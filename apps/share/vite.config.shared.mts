import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { cloudflare } from '@cloudflare/vite-plugin';
import { reactRouter } from '@react-router/dev/vite';
import { defineConfig, type Plugin, type PluginOption } from 'vite';

import { lobeIconImports } from '../../plugins/vite/lobeIconImports';
import { viteMarkdownImport } from '../../plugins/vite/markdownImport';
import { viteNodeModuleStub } from '../../plugins/vite/nodeModuleStub';
import { vitePlatformResolve } from '../../plugins/vite/platformResolve';
import {
  sharedRendererClientBuild,
  sharedRendererDedupe,
  sharedRendererDefine,
} from '../../plugins/vite/sharedRendererConfig';
import { stylexPlugin, stylexTokenModules } from '../../plugins/vite/stylex';

export interface ShareRrConfigOptions {
  /** Directory holding `app/` and `src/` — the submodule copy when a host repo overlays this app. */
  appRoot: string;
  /**
   * Extra SSR module stubs, by import specifier. A host repo overlaying this
   * app adds the store hubs only its own code reaches — the worker renders no
   * signed-in surface, so those must not enter its graph.
   */
  extraSsrStubs?: Record<string, string>;
  /** Repo whose files count as build inputs and are allowed by the dev server. */
  repoRoot: string;
  /**
   * Resolution for `@/*`. Vite 8 native tsconfigPaths walks to the tsconfig
   * nearest each importer, which loses a host repo's overlay paths — those
   * hosts pass their own resolver plugin here instead.
   */
  resolvePlugins?: PluginOption[];
}

const CLIENT_MODULE_RE = /\.client(?:\.[jt]sx?)?$/;
const CLIENT_RUNTIME_SPECIFIER_RE = /(?:\/clientModelRuntime|\/executors(?:\/index)?)$/;

export const createShareRrConfig = ({
  appRoot,
  extraSsrStubs,
  repoRoot,
  resolvePlugins,
}: ShareRrConfigOptions) => {
  const define = sharedRendererDefine({ isElectron: false, isMobile: false });
  const { 'process.env': _processEnvFallback, ...ssrDefine } = define;

  const stub = (file: string) => path.resolve(appRoot, 'app/stubs', file);

  const ssrStubs: Record<string, string> = {
    '@/business/client/trpc-headers': stub('trpcHeaders.ts'),
    '@/libs/trpc/client': stub('trpcClient.ts'),
    '@/services/global': stub('globalService.ts'),
    '@/spa/initialize/toolSurfaces': stub('toolSurfaces.ts'),
    '@/store/electron': stub('electronStore.ts'),
    '@/store/file': stub('fileStore.ts'),
    '@/store/user': stub('userStore.ts'),
    '@/utils/i18n/loadI18nNamespaceModule': stub('loadI18nNamespaceModule.ts'),
    'shiki': stub('shiki.ts'),
    'shiki/wasm': stub('shikiWasm.ts'),
    ...extraSsrStubs,
  };

  // Artboards are private to signed-in projects, and their canvas frames need the
  // main SPA's `virtual:canvas-runtime` plugin, which the Share build lacks.
  const appOnlyStubs: Record<string, string> = {
    '@/features/Artboard/Gallery/loader': stub('artboardLoader.ts'),
  };

  // A shared topic is read-only: it never runs a model or a builtin tool executor.
  // These two modules carry the model runtime and every tool's executor stack, and
  // with them a rebuild for most PRs. Matched by resolved file, because their
  // importers mix alias and relative specifiers.
  const sourceRoot = path.resolve(appRoot, '../../src');
  const clientRuntimeStubs: Record<string, string> = {
    [path.join(sourceRoot, 'services/chat/mecha/clientModelRuntime.ts')]:
      stub('clientModelRuntime.ts'),
    [path.join(sourceRoot, 'store/tool/slices/builtin/executors/index.ts')]:
      stub('builtinToolExecutors.ts'),
  };

  const shareClientRuntimeStubs = (): Plugin => ({
    applyToEnvironment: (environment) => environment.name === 'client',
    enforce: 'pre',
    name: 'share-client-runtime-stubs',
    async resolveId(source, importer, options) {
      if (!CLIENT_RUNTIME_SPECIFIER_RE.test(source)) return null;

      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return (resolved && clientRuntimeStubs[resolved.id.split('?')[0]!]) ?? null;
    },
  });

  const shareAppOnlyStubs = (): Plugin => ({
    enforce: 'pre',
    name: 'share-app-only-stubs',
    resolveId(source) {
      return appOnlyStubs[source];
    },
  });

  const shareSsrStubs = (): Plugin => ({
    applyToEnvironment: (environment) => environment.name === 'ssr',
    enforce: 'pre',
    name: 'share-ssr-stubs',
    resolveId(source) {
      return ssrStubs[source];
    },
  });

  // `clientOnly()` gates rendering, but the dynamic import still pulls the gated
  // graph into the worker bundle. Cutting it at resolve time is what actually
  // keeps the conversation stack out of build/server.
  const shareClientOnlyStub = (): Plugin => ({
    applyToEnvironment: (environment) => environment.name === 'ssr',
    name: 'share-client-only-stub',
    async resolveId(source, importer, options) {
      if (!CLIENT_MODULE_RE.test(source)) return null;

      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || !resolved.id.startsWith(appRoot)) return null;

      return stub('clientOnlyModule.tsx');
    },
  });

  const ssrChunkReport = (): Plugin => ({
    applyToEnvironment: (environment) => environment.name === 'ssr',
    generateBundle(_options, bundle) {
      const report: Record<string, unknown> = {};
      for (const [file, chunk] of Object.entries(bundle)) {
        if (chunk.type !== 'chunk') continue;
        report[file] = {
          dynamicImports: chunk.dynamicImports,
          imports: chunk.imports,
          modules: Object.keys(chunk.modules ?? {}),
          size: chunk.code.length,
        };
      }
      writeFileSync(path.resolve('ssr-chunk-report.json'), JSON.stringify(report));
    },
    name: 'share-ssr-chunk-report',
  });

  const ssrModuleTrace = (needle: string): Plugin => ({
    applyToEnvironment: (environment) =>
      environment.name === (process.env.SHARE_TRACE_ENV || 'ssr'),
    buildEnd() {
      const targets = [...this.getModuleIds()].filter((id) => id.includes(needle));
      for (const target of targets.slice(0, 2)) {
        const parent = new Map<string, string | null>([[target, null]]);
        const queue = [target];
        let found: string | null = null;
        while (queue.length > 0 && !found) {
          const current = queue.shift()!;
          const info = this.getModuleInfo(current);
          for (const importer of [...(info?.importers ?? []), ...(info?.dynamicImporters ?? [])]) {
            if (parent.has(importer)) continue;
            parent.set(importer, current);
            queue.push(importer);
            if (importer.startsWith(appRoot) || importer.includes('virtual:react-router')) {
              found = importer;
              break;
            }
          }
        }
        const chain: string[] = [];
        let cursor: string | null = found;
        while (cursor) {
          chain.push(cursor);
          cursor = parent.get(cursor) ?? null;
        }
        console.info(`\n=== module trace: ${target}`);
        console.info(chain.join('\n -> ') || '(no importer path found)');
      }
    },
    name: 'share-ssr-module-trace',
  });

  const buildInputIds = new Set<string>();

  const buildInputsManifest = (): Plugin => ({
    apply: 'build',
    buildEnd() {
      for (const id of this.getModuleIds()) {
        if (!id.startsWith(repoRoot)) continue;
        if (id.includes('/node_modules/') || id.includes('\0')) continue;
        buildInputIds.add(path.relative(repoRoot, id.split('?')[0]!));
      }
    },
    name: 'share-build-inputs-manifest',
    writeBundle(options) {
      if (!options.dir?.includes('build/server')) return;
      const manifest = [...buildInputIds].sort().join('\n');
      writeFileSync(path.resolve('build-inputs.txt'), `${manifest}\n`);
    },
  });

  const proxyTarget = process.env.SHARE_API_PROXY || 'https://app.lobehub.com';
  const backendProxy = Object.fromEntries(
    ['/api', '/oidc', '/trpc', '/webapi'].map((prefix) => [
      prefix,
      { changeOrigin: true, target: proxyTarget },
    ]),
  );

  const isDev = process.env.NODE_ENV !== 'production';

  return defineConfig({
    base: isDev ? '/' : process.env.VITE_CDN_BASE || '/',
    environments: {
      client: { build: sharedRendererClientBuild, define },
      ssr: { define: ssrDefine, optimizeDeps: { exclude: [...stylexTokenModules] } },
    },
    optimizeDeps: { exclude: [...stylexTokenModules] },
    plugins: [
      process.env.SHARE_CHUNK_REPORT ? ssrChunkReport() : undefined,
      process.env.SHARE_TRACE_MODULE ? ssrModuleTrace(process.env.SHARE_TRACE_MODULE) : undefined,
      shareAppOnlyStubs(),
      shareClientRuntimeStubs(),
      shareSsrStubs(),
      shareClientOnlyStub(),
      buildInputsManifest(),
      viteMarkdownImport(),
      viteNodeModuleStub(),
      vitePlatformResolve('web'),
      cloudflare({ viteEnvironment: { name: 'ssr' } }),
      // Both environments render StyleX components; the client build emits the CSS.
      stylexPlugin({ overlaySrcDirs: [path.join(repoRoot, 'src')] }),
      reactRouter(),
      ...lobeIconImports(),
      ...(resolvePlugins ?? []),
    ],
    resolve: {
      // The builtin-tool packages declare `@lobehub/ui: ^5` and resolve to an
      // older copy than the app's; without deduping, their render surfaces fail
      // to import components that only exist in the app's version.
      dedupe: [...sharedRendererDedupe, '@lobehub/ui'],
      tsconfigPaths: !resolvePlugins,
    },
    server: {
      fs: {
        allow: [repoRoot],
      },
      port: Number(process.env.SHARE_SPA_PORT_RR) || 3017,
      proxy: backendProxy,
    },
  });
};
