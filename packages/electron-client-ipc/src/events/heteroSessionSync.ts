export interface HeteroSessionSyncBroadcastEvents {
  /** The switch, the progress or a failure of the local session sync changed. */
  heteroSessionSyncUpdated: (params: void) => void;
}
