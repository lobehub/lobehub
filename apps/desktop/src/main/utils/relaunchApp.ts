import { app as electronApp } from 'electron';

import type { App } from '@/core/App';
import { createLogger } from '@/utils/logger';

const logger = createLogger('utils:relaunchApp');

export const relaunchApp = (app: App) => {
  logger.info('Relaunching the app');
  app.isQuiting = true;
  electronApp.releaseSingleInstanceLock();
  electronApp.relaunch({ args: process.argv.slice(1) });
  electronApp.quit();
};
