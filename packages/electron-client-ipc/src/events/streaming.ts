export interface StreamSystemKeysState {
  /** Whether system shortcuts (⌘Tab, ⌘Space) go to the stream; false when a permission is missing. */
  taken: boolean;
}

/**
 * A pairing this device takes part in, as it moves on. `viewer`: this device will view the other one
 * later (it asked, or was invited); `host`: the other one will view this computer (it invited it).
 * `confirm` asks the person here to compare `code` and answer `requestId`; `failed` says why.
 */
export interface StreamPairingState {
  code?: string;
  deviceId: string;
  reason?: string;
  requestId?: number;
  role: 'host' | 'viewer';
  sessionId: string;
  stage: 'code' | 'confirm' | 'connecting' | 'failed' | 'paired' | 'waiting';
}

export interface StreamingBroadcastEvents {
  /** To every window: a pairing this device takes part in moved on. */
  streamPairingChanged: (state: StreamPairingState) => void;
  /** To a streaming viewer window, each time it takes the keyboard on focus. */
  streamSystemKeysChanged: (state: StreamSystemKeysState) => void;
}
