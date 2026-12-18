import path from 'node:path';

import { defineConfig, type UserConfig } from 'vite';

import { viteOsPlatformResolve } from '../../plugins/vite/osPlatformResolve';
import { getNativeExternalDependencies } from './native-deps.config.mjs';
<<<<<<< HEAD
import { SHELL_NODE_MODULES_BANNER } from './src/main/modules/streaming/host/shellModules';
=======
>>>>>>> origin/main
import {
  loadDesktopEnv,
  MAIN_NODE_TARGET,
  mainProcessAlias,
  nodeExternals,
  processEnvDefine,
} from './vite.shared';

/**
 * The device-streaming host runs in an Electron utility process, where `electron.app` and the rest
 * of the main-process API do not exist. A build of its own keeps it from sharing chunks with the
 * main bundle: a shared chunk would drag in `main-app` and start the whole application graph.
 */
export default defineConfig(async ({ mode }) => {
  loadDesktopEnv(mode);
  const isDev = mode === 'development';

  return {
    build: {
      copyPublicDir: false,
      emptyOutDir: true,
      lib: {
        entry: {
          streamHost: path.resolve(__dirname, 'src/main/modules/streaming/host/streamHost.ts'),
        },
        fileName: (_format, entryName) => `${entryName}.js`,
        formats: ['cjs'],
      },
      minify: !isDev,
      modulePreload: false,
      outDir: 'dist/streamHost',
      reportCompressedSize: false,
      rolldownOptions: {
        external: [...nodeExternals, ...getNativeExternalDependencies()],
<<<<<<< HEAD
        output: { banner: SHELL_NODE_MODULES_BANNER, codeSplitting: false },
=======
        output: { codeSplitting: false },
>>>>>>> origin/main
      },
      sourcemap: isDev ? 'inline' : false,
      target: MAIN_NODE_TARGET,
    },
    define: { ...processEnvDefine },
    plugins: [viteOsPlatformResolve()],
    publicDir: false,
    resolve: { alias: mainProcessAlias },
    root: __dirname,
  } satisfies UserConfig;
});
