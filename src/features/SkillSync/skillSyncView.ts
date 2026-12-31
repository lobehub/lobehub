import type { SkillSyncEntry, SkillSyncOutcome } from '@lobechat/electron-client-ipc';

export type SkillSyncAction =
  /** Look at the versions side by side and keep one. */
  | 'choose'
  /** Read the named files, then upload anyway. */
  | 'confirmKeys'
  | 'download'
  | 'openFolder'
  | 'upload';

/** What the page says about a skill on this computer, above its content. */
export type SkillSyncNote =
  | {
      key:
        | 'cloudChanges'
        | 'conflict'
        | 'deletedInCloud'
        | 'folderTaken'
        | 'frontMatter'
        | 'localChanges'
        | 'sameName';
    }
  | { count: number; key: 'duplicate' }
  | { file: string; key: 'credentials' }
  | { key: 'failed' | 'unreadable'; reason: string }
  | { key: 'linkedFrom'; path: string };

export interface SkillSyncView {
  action?: SkillSyncAction;
  note?: SkillSyncNote;
  /** Nothing moves until the person decides. */
  warning?: boolean;
}

const attention = (note: SkillSyncNote, action?: SkillSyncAction): SkillSyncView => ({
  action,
  note,
  warning: true,
});

/** States that need a decision, whether or not the library has the skill. */
const blockedView = (entry: SkillSyncEntry): SkillSyncView | undefined => {
  switch (entry.state) {
    case 'conflict': {
      return attention({ key: 'conflict' }, 'choose');
    }
    case 'duplicate': {
      return attention({ count: entry.duplicates?.length ?? 2, key: 'duplicate' }, 'choose');
    }
    case 'unreadable': {
      return attention({ key: 'unreadable', reason: entry.problem ?? '' }, 'openFolder');
    }
    default: {
      return entry.credentialFiles?.length
        ? attention({ file: entry.credentialFiles[0], key: 'credentials' }, 'confirmKeys')
        : undefined;
    }
  }
};

/**
 * A library skill on this computer. A skill in step, or one the automatic sync will carry
 * by itself, says nothing.
 */
export const librarySkillView = (
  entry: SkillSyncEntry | undefined,
  { autoSync, problem }: { autoSync: boolean; problem?: SkillSyncOutcome },
): SkillSyncView => {
  if (!entry) return {};
  const blocked = blockedView(entry);
  if (blocked) return blocked;

  const absent = entry.state === 'cloud-only' || entry.state === 'missing-locally';
  const pending = absent || entry.state === 'local-changes' || entry.state === 'cloud-changes';
  if (pending && problem?.code === 'folder-taken') return attention({ key: 'folderTaken' });
  if (pending && problem?.code === 'front-matter')
    return attention({ key: 'frontMatter' }, 'openFolder');
  if (pending && problem?.action === 'failed')
    return attention(
      { key: 'failed', reason: problem.reason ?? '' },
      absent ? 'download' : undefined,
    );

  if (absent) return { action: 'download' };
  if (autoSync) return {};
  if (entry.state === 'local-changes') return { action: 'upload', note: { key: 'localChanges' } };
  if (entry.state === 'cloud-changes') return { action: 'download', note: { key: 'cloudChanges' } };
  return {};
};

/** A folder with no library skill of its own. */
export const localSkillView = (entry: SkillSyncEntry): SkillSyncView => {
  if (entry.shadows) return { action: 'openFolder', note: { key: 'sameName' } };
  const blocked = blockedView(entry);
  if (blocked) return blocked;
  if (entry.state === 'deleted-in-cloud')
    return { action: 'upload', note: { key: 'deletedInCloud' } };
  if (entry.linkTarget)
    return { action: 'upload', note: { key: 'linkedFrom', path: entry.linkTarget } };
  return { action: 'upload' };
};

/** One of the contents a person can choose between; without a folder it is the library's. */
export interface SkillVersionOption {
  dir?: string;
  key: string;
}

export const CLOUD_VERSION = 'cloud';

const TWO_SIDED = new Set<SkillSyncEntry['state']>(['cloud-changes', 'conflict', 'local-changes']);

/** The contents there are to read, or nothing when there is only one. */
export const skillVersionOptions = (entry: SkillSyncEntry | undefined): SkillVersionOption[] => {
  if (!entry || entry.shadows) return [];
  const dirs =
    entry.state === 'duplicate'
      ? (entry.duplicates ?? [])
      : TWO_SIDED.has(entry.state) && entry.dir
        ? [entry.dir]
        : [];
  if (dirs.length === 0) return [];
  return [...(entry.id ? [{ key: CLOUD_VERSION }] : []), ...dirs.map((dir) => ({ dir, key: dir }))];
};

/** The agent folder a skill sits in, whichever separator the OS uses: `~/.claude`. */
export const skillRootLabel = (dir: string): string =>
  `~/.${(dir.split(/[/\\]/).filter(Boolean).at(-3) ?? '').replace(/^\./, '')}`;
