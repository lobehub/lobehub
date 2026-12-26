import type { SkillSyncEntry, SkillSyncSnapshot } from '@lobechat/electron-client-ipc';

import { librarySkillView, localSkillView, type SkillSyncView } from './skillSyncView';

export interface SkillSyncItem {
  entry: SkillSyncEntry;
  view: SkillSyncView;
}

/** The sync page's lists, in the order they ask for attention. */
export const SKILL_SYNC_GROUPS = ['decide', 'changes', 'local', 'cloud'] as const;
export type SkillSyncGroup = (typeof SKILL_SYNC_GROUPS)[number];

export interface SkillSyncOverview {
  groups: Record<SkillSyncGroup, SkillSyncItem[]>;
  /** Skills that are the same on both sides. */
  synced: number;
}

/** Everything that is not the same on both sides, by what it takes to settle it. */
export const skillSyncOverview = (snapshot: SkillSyncSnapshot | undefined): SkillSyncOverview => {
  const groups: SkillSyncOverview['groups'] = { changes: [], cloud: [], decide: [], local: [] };
  let synced = 0;
  if (!snapshot) return { groups, synced };

  for (const entry of snapshot.entries) {
    const linked = !!entry.id && !entry.shadows;
    const problem = snapshot.problems.find(({ name }) => name === entry.name);
    const view = linked
      ? librarySkillView(entry, { autoSync: snapshot.autoSync, problem })
      : localSkillView(entry);
    const item = { entry, view };

    if (view.warning) groups.decide.push(item);
    else if (!linked) groups.local.push(item);
    else if (entry.state === 'cloud-only' || entry.state === 'missing-locally')
      groups.cloud.push(item);
    else if (entry.state === 'local-changes' || entry.state === 'cloud-changes')
      groups.changes.push(item);
    else synced += 1;
  }
  return { groups, synced };
};

export type SkillSyncStatus =
  | 'changes'
  | 'checking'
  | 'decide'
  | 'failed'
  /** Nothing has been synced on this computer yet. */
  | 'idle'
  | 'synced'
  | 'syncing';

/** The one thing to say about this computer. Skills kept only here on purpose are no problem. */
export const skillSyncStatus = (
  snapshot: SkillSyncSnapshot | undefined,
  { groups, synced }: SkillSyncOverview,
  failed: boolean,
): SkillSyncStatus => {
  if (failed) return 'failed';
  if (!snapshot) return 'checking';
  if (groups.decide.length > 0) return 'decide';
  if (snapshot.autoSync && !snapshot.lastSyncedAt) return 'syncing';
  if (groups.changes.length > 0) return 'changes';
  return snapshot.autoSync || synced > 0 ? 'synced' : 'idle';
};
