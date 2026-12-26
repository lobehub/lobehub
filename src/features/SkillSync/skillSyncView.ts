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

/**
 * What "upload all" takes: only what one click can settle. Links lead into a project, and a
 * skill deleted from the library was deleted on purpose; both stay a choice of their own.
 */
export const uploadableDirs = (entries: SkillSyncEntry[]): string[] =>
  entries.flatMap((entry) => {
    const { action, note } = localSkillView(entry);
    return action === 'upload' && !note && entry.dir ? entry.dir : [];
  });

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

/** `/home/me/.claude/skills/deploy` → `claude` and `deploy`, whichever separator the OS uses. */
const splitSkillDir = (dir: string) => {
  const parts = dir.split(/[/\\]/).filter(Boolean);
  return { name: parts.at(-1) ?? '', source: (parts.at(-3) ?? '').replace(/^\./, '') };
};

export const localSkillPath = (dir: string): string => {
  const { name, source } = splitSkillDir(dir);
  return `/skills/local/${encodeURIComponent(source)}/${encodeURIComponent(name)}`;
};

/** Where this computer and the library are compared. */
export const SKILL_SYNC_PATH = '/skills/sync';

/** The agent folder a skill sits in: `~/.claude`. */
export const skillRootLabel = (dir: string): string => `~/.${splitSkillDir(dir).source}`;

const entryDirs = ({ dir, duplicates }: SkillSyncEntry) => [
  ...(dir ? [dir] : []),
  ...(duplicates ?? []),
];

/** Where a skill's row leads: its library page, or its folder's while it is only here. */
export const skillEntryPath = (entry: SkillSyncEntry): string | undefined => {
  if (entry.id && !entry.shadows) return `/skills/library/${entry.id}`;
  const [dir] = entryDirs(entry);
  return dir && localSkillPath(dir);
};

/** The entry and folder a local page's address names. */
export const findLocalSkill = (
  entries: SkillSyncEntry[],
  { name, source }: { name?: string; source?: string },
): { dir: string; entry: SkillSyncEntry } | undefined => {
  for (const entry of entries) {
    const dir = entryDirs(entry).find((item) => {
      const parts = splitSkillDir(item);
      return parts.name === name && parts.source === source;
    });
    if (dir) return { dir, entry };
  }
};

export const matchesKeyword = (name: string, keyword: string): boolean =>
  name.toLowerCase().includes(keyword.trim().toLowerCase());
