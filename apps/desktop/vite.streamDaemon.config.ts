import path from 'node:path';

import { defineConfig, type UserConfig } from 'vite';

import { viteOsPlatformResolve } from '../../plugins/vite/osPlatformResolve';
import { getNativeExternalDependencies } from './native-deps.config.mjs';
import { SHELL_NODE_MODULES_BANNER } from './src/main/modules/streaming/host/shellModules';
import {
  loadDesktopEnv,
  MAIN_NODE_TARGET,
  mainProcessAlias,
  nodeExternals,
  processEnvDefine,
} from './vite.shared';

/**
 * The stream host daemon runs the app's binary as plain Node, detached from the app, so it has no
 * Electron API at all. It is built into the stream host's folder (built first, by
 * vite.streamHost.config.ts) because it forks that bundle for each session.
 */
export default defineConfig(async ({ mode }) => {
  loadDesktopEnv(mode);
  const isDev = mode === 'development';

  return {
    build: {
      copyPublicDir: false,
      emptyOutDir: false,
      lib: {
        entry: {
          streamDaemon: path.resolve(__dirname, 'src/main/modules/streaming/daemon/entry.ts'),
        },
        fileName: (_format, entryName) => `${entryName}.js`,
        formats: ['cjs'],
      },
      minify: !isDev,
      modulePreload: false,
      outDir: path.resolve(__dirname, 'dist/streamHost'),
      reportCompressedSize: false,
      rolldownOptions: {
        external: [...nodeExternals, ...getNativeExternalDependencies()],
        output: { banner: SHELL_NODE_MODULES_BANNER, codeSplitting: false },
      },
      sourcemap: isDev ? 'inline' : false,
      target: MAIN_NODE_TARGET,
    },
    define: { ...processEnvDefine },
    plugins: [viteOsPlatformResolve()],
    publicDir: false,
    // Node builds, as for the main process: ws's browser entry only throws.
    resolve: {
      alias: mainProcessAlias,
      conditions: ['node'],
      mainFields: ['module', 'jsnext:main', 'jsnext'],
    },
    root: __dirname,
  } satisfies UserConfig;
});
