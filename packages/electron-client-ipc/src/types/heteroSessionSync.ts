/** Mirrors `HeteroSessionImportSource` in `@lobechat/types`: this is a leaf package. */
export type HeteroSessionSyncSource = 'claude-code' | 'codex';

/** Where the sessions of one CLI go. */
export interface HeteroSessionSyncTarget {
  agentId: string;
  /** The Workspace of the agent; absent for a personal one. */
  workspaceId?: string;
}

/** One account's choice on this computer. */
export interface HeteroSessionSyncConfig {
  enabled: boolean;
  /** Epoch milliseconds at which it was switched on. */
  enabledAt?: number;
  /** Also bring in sessions from before it was switched on. */
  includeHistory: boolean;
  /** A CLI without a target is not synced. */
  targets: Partial<Record<HeteroSessionSyncSource, HeteroSessionSyncTarget>>;
}

export type HeteroSessionSyncUpdate = Partial<Omit<HeteroSessionSyncConfig, 'enabledAt'>>;

/** A session that could not be uploaded. */
export interface HeteroSessionSyncFailure {
  error: string;
  filePath: string;
  title?: string;
}

export interface HeteroSessionSyncState {
  config: HeteroSessionSyncConfig;
  /** Why syncing waits: no connection, a busy server, an expired sign-in. It goes on by itself. */
  error?: string;
  failures: HeteroSessionSyncFailure[];
  /** The CLIs that have a session folder on this computer. */
  found: HeteroSessionSyncSource[];
  /** Epoch milliseconds of the last upload since the app started. */
  lastSyncedAt?: number;
  /** Sessions still to look at. */
  pending: number;
  /** Sessions that are topics now. */
  synced: number;
  /** An upload or a look at the folders is under way. */
  syncing: boolean;
  /** CLIs whose agent is gone or not usable any more. Choosing one again goes on. */
  unavailable: HeteroSessionSyncSource[];
}
