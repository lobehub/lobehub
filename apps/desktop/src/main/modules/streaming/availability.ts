import type { DataSyncConfig } from '@lobechat/electron-client-ipc';

/**
 * Remote view is a LobeHub Cloud feature: a desktop signed in to a self-hosted server neither
 * publishes its screen nor views another device's. The legacy `local` mode reads as Cloud.
 */
export const streamingAvailable = (config: Pick<DataSyncConfig, 'storageMode'> | undefined) =>
  config?.storageMode !== 'selfHost';
