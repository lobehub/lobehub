import path from 'node:path';

import { defineConfig, type Plugin, type UserConfig } from 'vite';

import { viteOsPlatformResolve } from '../../plugins/vite/osPlatformResolve';
import { getNativeExternalDependencies } from './native-deps.config.mjs';
import { SHELL_NODE_MODULES_BANNER } from './src/main/modules/streaming/host/shellModules';
import { stageScrcpyServer } from './src/main/modules/streaming/sources/android/scrcpyServer';
import {
  loadDesktopEnv,
  MAIN_NODE_TARGET,
  mainProcessAlias,
  nodeExternals,
  processEnvDefine,
} from './vite.shared';

const OUT_DIR = path.resolve(__dirname, 'dist/streamHost');

/**
 * Ships the scrcpy server jar next to the host bundle, so it reaches users with the installer and
 * with core updates alike and a phone never waits on a download. It is fetched at build time (our
 * mirror first, then GitHub) into a cache reused across builds. A release build fails without it; a
 * development build only warns, and the host then downloads it on first use.
 */
const scrcpyServer = (isDev: boolean): Plugin => ({
  async closeBundle() {
    try {
      await stageScrcpyServer(
        OUT_DIR,
        path.resolve(__dirname, 'node_modules/.cache/scrcpy-server'),
      );
    } catch (error) {
      if (!isDev) throw error;
      console.warn(`[streamHost] scrcpy server not staged: ${(error as Error).message}`);
    }
  },
  name: 'lobehub:scrcpy-server',
});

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
      outDir: OUT_DIR,
      reportCompressedSize: false,
      rolldownOptions: {
        external: [...nodeExternals, ...getNativeExternalDependencies()],
        output: { banner: SHELL_NODE_MODULES_BANNER, codeSplitting: false },
      },
      sourcemap: isDev ? 'inline' : false,
      target: MAIN_NODE_TARGET,
    },
    define: { ...processEnvDefine },
    plugins: [viteOsPlatformResolve(), scrcpyServer(isDev)],
    publicDir: false,
    resolve: { alias: mainProcessAlias },
    root: __dirname,
  } satisfies UserConfig;
});
