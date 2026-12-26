import type { SkillSyncEntry, SkillSyncOutcome } from '@lobechat/electron-client-ipc';

export type SkillSyncRowAction =
  'download' | 'openFolder' | 'resolveConflict' | 'resolveDuplicate' | 'reviewFiles' | 'upload';

/** A second line of the row that replaces the skill's description. */
export type SkillSyncNote =
  | { key: 'conflict' | 'deletedInCloud' | 'folderTaken' | 'frontMatter' | 'sameName' }
  | { count: number; key: 'duplicate' }
  | { file: string; key: 'credentials' }
  | { key: 'failed' | 'unreadable'; reason: string }
  | { key: 'linkedFrom'; path: string };

export interface SkillSyncRowView {
  action?: SkillSyncRowAction;
  /** Offered in the menu: the skill is fine, this computer just does not have it. */
  downloadable?: boolean;
  note?: SkillSyncNote;
  /** Nothing moves until the person decides. */
  warning?: boolean;
}

const attention = (note: SkillSyncNote, action?: SkillSyncRowAction): SkillSyncRowView => ({
  action,
  note,
  warning: true,
});

const credentials = (files: string[]) =>
  attention({ file: files[0], key: 'credentials' }, 'reviewFiles');

/** States that need a decision, whichever list the row is in. */
const blockedView = (entry: SkillSyncEntry): SkillSyncRowView | undefined => {
  switch (entry.state) {
    case 'conflict': {
      return attention({ key: 'conflict' }, 'resolveConflict');
    }
    case 'duplicate': {
      return attention(
        { count: entry.duplicates?.length ?? 2, key: 'duplicate' },
        'resolveDuplicate',
      );
    }
    case 'unreadable': {
      return attention({ key: 'unreadable', reason: entry.problem ?? '' }, 'openFolder');
    }
    default: {
      return entry.credentialFiles?.length ? credentials(entry.credentialFiles) : undefined;
    }
  }
};

/**
 * A library skill's row on this computer. A skill in step, or one the automatic sync will
 * carry by itself, says nothing.
 */
export const librarySkillView = (
  entry: SkillSyncEntry | undefined,
  { autoSync, problem }: { autoSync: boolean; problem?: SkillSyncOutcome },
): SkillSyncRowView => {
  if (!entry) return {};
  const blocked = blockedView(entry);
  if (blocked) return blocked;

  const downloadable = entry.state === 'cloud-only' || entry.state === 'missing-locally';
  const pending =
    downloadable || entry.state === 'local-changes' || entry.state === 'cloud-changes';
  if (pending && problem?.code === 'folder-taken') return attention({ key: 'folderTaken' });
  if (pending && problem?.code === 'front-matter')
    return attention({ key: 'frontMatter' }, 'openFolder');
  if (pending && problem?.action === 'failed')
    return { ...attention({ key: 'failed', reason: problem.reason ?? '' }), downloadable };

  if (downloadable) return { downloadable };
  if (autoSync) return {};
  if (entry.state === 'local-changes') return { action: 'upload' };
  if (entry.state === 'cloud-changes') return { action: 'download' };
  return {};
};

/** A folder with no library skill of its own. */
export const localSkillView = (entry: SkillSyncEntry): SkillSyncRowView => {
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
 * What "upload all" takes: only what one click can settle. Links lead into a project, and
 * a skill deleted from the library was deleted on purpose; both stay a choice of their own.
 */
export const uploadableDirs = (entries: SkillSyncEntry[]): string[] =>
  entries.flatMap((entry) => {
    const { action, note } = localSkillView(entry);
    return action === 'upload' && !note && entry.dir ? entry.dir : [];
  });
