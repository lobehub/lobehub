import type { LocalSkillAgentId } from '@lobechat/heterogeneous-agents/localSkillAgents';

/** An agent on this computer and one skill. */
export interface SkillAgentAccess {
  id: LocalSkillAgentId;
  /** It has the skill through this other agent's folder, so it cannot be switched off alone. */
  lockedBy?: LocalSkillAgentId;
  /** Switching it off moves the folder out of the one it is in now. */
  moves?: boolean;
  on: boolean;
}

/** How a skill folder on this computer compares with the library: `lh skill status`. */
export type SkillSyncState =
  | 'cloud-changes'
  | 'cloud-only'
  | 'conflict'
  | 'deleted-in-cloud'
  | 'duplicate'
  | 'local-changes'
  | 'local-only'
  | 'missing-locally'
  | 'synced'
  | 'unreadable';

/** A folder of a skill on this computer. */
export interface SkillFolder {
  /** As the agent on this computer sees it. */
  dir: string;
  /** Set when removing the skill only takes links away: where its files stay. */
  keptAt?: string;
}

export interface SkillSyncEntry {
  /** The agents found on this computer; absent from a CLI older than this. */
  agents?: SkillAgentAccess[];
  /** Files that would stop an upload because they may hold a key or password. */
  credentialFiles?: string[];
  description?: string;
  /** The folder, as the agent on this computer sees it. */
  dir?: string;
  /** The same as `credentialFiles`, for each folder of a `duplicate` that has any. */
  duplicateCredentialFiles?: Record<string, string[]>;
  /** The folders of a `duplicate`. */
  duplicates?: string[];
  /** Every folder of it here; absent from a CLI that cannot remove them. */
  folders?: SkillFolder[];
  /** The library skill, absent while it exists only here. */
  id?: string;
  /** Set when the folder is a link to somewhere else, such as a project. */
  linkTarget?: string;
  name: string;
  /** Why it is `unreadable`. */
  problem?: string;
  /** The library's skill of this name already follows this other folder. */
  shadows?: string;
  state: SkillSyncState;
  /** The first-level heading of its `SKILL.md`. */
  title?: string;
}

export type SkillSyncProblem =
  'credentials' | 'different-skill' | 'folder-taken' | 'followed' | 'front-matter';

export interface SkillSyncOutcome {
  action:
    | 'blocked'
    | 'conflict'
    | 'failed'
    | 'linked'
    | 'pulled'
    | 'pushed'
    | 'removed'
    | 'skipped'
    | 'unchanged'
    | 'unlinked';
  /** Where the local changes a forced download replaced, or a removed folder, were kept. */
  backup?: string;
  code?: SkillSyncProblem;
  dir?: string;
  files?: string[];
  name: string;
  reason?: string;
}

export interface SkillSyncChange {
  /** `up` went to the cloud, `down` came to this computer. */
  direction: 'down' | 'up';
  name: string;
}

/** One run of this computer that changed something. */
export interface SkillSyncRecord {
  /** Epoch milliseconds. */
  at: number;
  changes: SkillSyncChange[];
  trigger: 'auto' | 'manual';
}

/** What this computer last knew, for the signed-in account's own library. */
export interface SkillSyncSnapshot {
  /** The agents found on this computer, also while there is no skill to list. */
  agents: LocalSkillAgentId[];
  autoSync: boolean;
  entries: SkillSyncEntry[];
  /** What this computer synced, newest first. */
  history: SkillSyncRecord[];
  /** Why the last run did not finish. */
  lastError?: string;
  /** Epoch milliseconds of the last run over every synced skill that finished. */
  lastSyncedAt?: number;
  /** Skills the last run left behind. */
  problems: SkillSyncOutcome[];
}

export interface SkillSyncUploadParams {
  /** Upload although a file seems to hold a key or password. */
  allowSecrets?: boolean;
  /** Folders to upload. */
  dirs: string[];
  /** Replace what the library has, which keeps the old version in its history. */
  force?: boolean;
}

export interface SkillSyncDownloadParams {
  /** Replace local changes, after backing the folder up. */
  force?: boolean;
  /** Library skill ids. */
  ids: string[];
}

export interface SkillSyncSwitchParams {
  agents: LocalSkillAgentId[];
  on: boolean;
  /**
   * With `on: false`: only keep the automatic sync from downloading what is not here, and
   * take nothing away. Decided on a fresh look at the folders, not on what the page knows.
   */
  onlyAbsent?: boolean;
  /** Skill names or library ids. One that is only in the library is downloaded first. */
  skills: string[];
}

export interface SkillSyncRemoveParams {
  /** Folders to take off this computer. The library keeps its skill. */
  dirs: string[];
}

/** A skill folder on this computer, read for display. */
export interface LocalSkillContent {
  /** Files beside `SKILL.md`; one without `content` is binary or too long to show. */
  files: { content?: string; path: string }[];
  /** Changes when any file does. */
  revision: string;
  skillMd: string;
}
