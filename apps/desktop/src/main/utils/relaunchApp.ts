import { app as electronApp } from 'electron';

import type { App } from '@/core/App';
import { markAppRestarting } from '@/modules/streaming/native/quitIntent';
import { createLogger } from '@/utils/logger';

const logger = createLogger('utils:relaunchApp');

/**
 * Restarts the app. The native streaming helper keeps its sessions for the new process, unless
 * `restartStreamHost` asks for a fresh helper too (one that must pick up a new macOS decision).
 */
export const relaunchApp = (app: App, options: { restartStreamHost?: boolean } = {}) => {
  logger.info('Relaunching the app');
  if (!options.restartStreamHost) markAppRestarting();
  app.isQuiting = true;
  electronApp.releaseSingleInstanceLock();
  electronApp.relaunch({ args: process.argv.slice(1) });
  electronApp.quit();
};
