export interface StreamSystemKeysState {
  /** Whether system shortcuts (⌘Tab, ⌘Space) go to the stream; false when a permission is missing. */
  taken: boolean;
}

export interface StreamingBroadcastEvents {
  /** To a streaming viewer window, each time it takes the keyboard on focus. */
  streamSystemKeysChanged: (state: StreamSystemKeysState) => void;
}
