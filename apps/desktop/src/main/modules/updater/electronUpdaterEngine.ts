import log from 'electron-log';
import { autoUpdater } from 'electron-updater';

import { isDev } from '@/const/env';
import { shellInfo } from '@/const/shell';
import { getDesktopEnv } from '@/env';
import type { LogLevel } from '@/utils/structuredLog';
import { writeStructuredLog } from '@/utils/structuredLog';

import { UPDATE_SERVER_URL } from './configs';
import type { UpdateEngine } from './engine';
import { requireSignedInstallers, type SignableUpdater } from './installerSignature';

autoUpdater.autoInstallOnAppQuit = false;

/**
 * electron-updater's own lines keep going to `main.log` (the update-test docs
 * grep it) and also reach `main.jsonl` with the rest of the main process.
 */
const toUpdaterLogger = (level: LogLevel) => (message?: unknown) => {
  log[level](message);
  writeStructuredLog({ level, message, ns: 'electron-updater', process: 'main' });
};
const updaterLogger = {
  debug: toUpdaterLogger('debug'),
  error: toUpdaterLogger('error'),
  info: toUpdaterLogger('info'),
  warn: toUpdaterLogger('warn'),
};

export const electronUpdaterEngine: UpdateEngine = {
  checkForUpdates: () => autoUpdater.checkForUpdates(),
  configure: (channel) => {
    log.transports.file.level = 'info';
    autoUpdater.logger = updaterLogger;
    autoUpdater.autoDownload = false;
    autoUpdater.forceDevUpdateConfig = isDev || getDesktopEnv().FORCE_DEV_UPDATE_CONFIG;
    autoUpdater.allowPrerelease = channel !== 'stable';
    if (!autoUpdater.forceDevUpdateConfig) {
      const baseUrl = UPDATE_SERVER_URL?.replace(/\/(stable|nightly|canary|beta)\/?$/, '').replace(
        /\/$/,
        '',
      );
      autoUpdater.channel = channel;
      autoUpdater.setFeedURL(
        baseUrl
          ? { provider: 'generic', url: `${baseUrl}/${channel}` }
          : { owner: 'lobehub', provider: 'github', repo: 'lobehub' },
      );
    }
    // The channel setter mutates this flag. Windows/Linux retain rollback support; on Windows a
    // republished older yml must first be signed with
    // scripts/electronWorkflow/signWindowsUpdateManifests.js.
    autoUpdater.allowDowngrade = true;
    requireSignedInstallers(autoUpdater as unknown as SignableUpdater, {
      publicKey: shellInfo?.publicKey,
    });
  },
  downloadUpdate: () => autoUpdater.downloadUpdate(),
  installOnQuit: () => {
    autoUpdater.autoInstallOnAppQuit = true;
  },
  isActive: () => autoUpdater.isUpdaterActive(),
  kind: 'electron-updater',
  on: (event, listener) => {
    autoUpdater.on(event, listener as (...args: any[]) => void);
  },
  quitAndInstall: () => autoUpdater.quitAndInstall(true, true),
};
