/**
 * Application settings storage related constants
 */
import { DEFAULT_ELECTRON_DESKTOP_SHORTCUTS } from '@lobechat/const/desktopGlobalShortcuts';
import type { NetworkProxySettings } from '@lobechat/electron-client-ipc';

import { appStorageDir } from '@/const/dir';
import { UPDATE_CHANNEL } from '@/modules/updater/configs';
import type { ElectronMainStore } from '@/types/store';

/**
 * Storage name
 */
export const STORE_NAME = 'lobehub-settings';

export const defaultProxySettings: NetworkProxySettings = {
  enableProxy: false,
  proxyBypass: 'localhost, 127.0.0.1, ::1',
  proxyPort: '',
  proxyRequireAuth: false,
  proxyServer: '',
  proxyType: 'http',
};

/**
 * Storage default values
 */
export const STORE_DEFAULTS: ElectronMainStore = {
  appTrayVisible: true,
  dataSyncConfig: { storageMode: 'cloud' },
  debugLoggingEnabled: false,
  deviceSecretIdentity: null,
  deviceSecretPairedClientInfo: {},
  deviceSecretPairedClients: [],
  encryptedTokens: {},
  gatewayDeviceId: '',
  gatewayEnabled: true,
  gatewayKeepAwake: true,
  gatewayWorkspaceEnrollmentsByAccount: {},
  heteroSessionDirPrefs: {},
  heteroTracingEnabled: false,
  imessageBridgeConfigs: [],
  lastWorkspaceSlugByAccount: {},
  locale: 'auto',
  localFileWorkspaceRoots: [],
  networkProxy: defaultProxySettings,
  pendingRestoreRoute: '',
  remoteDebuggingEnabled: false,
  shortcuts: DEFAULT_ELECTRON_DESKTOP_SHORTCUTS,
  skillAutoSyncAccounts: [],
  skillSyncRecords: {},
  storagePath: appStorageDir,
  streamingPeerIdentities: {},
  streamingSimulatorsTrustAccount: true,
  streamingUnattendedViewers: {},
  streamingViewerCredentials: {},
  themeMode: 'system',
  updateChannel: UPDATE_CHANNEL,
  windowsShellMode: 'auto',
};
