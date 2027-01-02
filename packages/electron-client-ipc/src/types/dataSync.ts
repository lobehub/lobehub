export type StorageMode = 'cloud' | 'selfHost';
export enum StorageModeEnum {
  Cloud = 'cloud',
  SelfHost = 'selfHost',
}

/**
 * Remote server configuration related events
 */
export interface DataSyncConfig {
  active?: boolean;
  remoteServerUrl?: string;
  storageMode: StorageMode;
}

/**
 * `authorizationFailed.error` when macOS keeps LobeHub off the local network the server is on.
 */
export const AUTHORIZATION_LOCAL_NETWORK_DENIED = 'local_network_denied';
