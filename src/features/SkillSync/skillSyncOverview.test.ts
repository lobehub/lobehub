import type { SkillSyncEntry, SkillSyncSnapshot } from '@lobechat/electron-client-ipc';
import { describe, expect, it } from 'vitest';

import { skillSyncOverview, skillSyncStatus } from './skillSyncOverview';

const snapshotOf = (
  entries: SkillSyncEntry[],
  rest: Partial<SkillSyncSnapshot> = {},
): SkillSyncSnapshot => ({
  agents: [],
  autoSync: false,
  entries,
  history: [],
  problems: [],
  ...rest,
});

const namesOf = (snapshot: SkillSyncSnapshot) => {
  const { groups, synced } = skillSyncOverview(snapshot);
  return {
    changes: groups.changes.map(({ entry }) => entry.name),
    cloud: groups.cloud.map(({ entry }) => entry.name),
    decide: groups.decide.map(({ entry }) => entry.name),
    local: groups.local.map(({ entry }) => entry.name),
    synced,
  };
};

const statusOf = (snapshot?: SkillSyncSnapshot, failed = false) =>
  skillSyncStatus(snapshot, skillSyncOverview(snapshot), failed);

describe('skillSyncOverview', () => {
  it('sorts skills by what it takes to settle them', () => {
    expect(
      namesOf(
        snapshotOf(
          [
            { id: '1', name: 'same', state: 'synced' },
            { id: '2', name: 'edited-here', state: 'local-changes' },
            { id: '3', name: 'edited-there', state: 'cloud-changes' },
            { id: '4', name: 'both', state: 'conflict' },
            { id: '5', name: 'absent', state: 'cloud-only' },
            { id: '6', name: 'taken', state: 'cloud-only' },
            { dir: '/h/.claude/skills/new', name: 'new', state: 'local-only' },
            { credentialFiles: ['.env'], name: 'keys', state: 'local-only' },
            // Shares a synced skill's name: it is this computer's, not the library's.
            { id: '1', name: 'same', shadows: '/h/.agents/skills/same', state: 'conflict' },
          ],
          { problems: [{ action: 'conflict', code: 'folder-taken', name: 'taken' }] },
        ),
      ),
    ).toEqual({
      changes: ['edited-here', 'edited-there'],
      cloud: ['absent'],
      decide: ['both', 'taken', 'keys'],
      local: ['new', 'same'],
      synced: 1,
    });
  });
});

describe('skillSyncStatus', () => {
  const synced: SkillSyncEntry = { id: '1', name: 'same', state: 'synced' };
  const local: SkillSyncEntry = { name: 'new', state: 'local-only' };

  it('says the most urgent thing', () => {
    const conflict: SkillSyncEntry = { id: '2', name: 'both', state: 'conflict' };
    const changed: SkillSyncEntry = { id: '3', name: 'edited', state: 'local-changes' };
    expect(statusOf()).toBe('checking');
    expect(statusOf(undefined, true)).toBe('failed');
    expect(statusOf(snapshotOf([conflict, changed]))).toBe('decide');
    expect(statusOf(snapshotOf([changed]))).toBe('changes');
    expect(statusOf(snapshotOf([synced]), true)).toBe('failed');
  });

  it('takes a skill kept only here as no problem, and an untouched computer as not started', () => {
    expect(statusOf(snapshotOf([synced, local]))).toBe('synced');
    expect(statusOf(snapshotOf([local]))).toBe('idle');
    expect(statusOf(snapshotOf([local], { autoSync: true }))).toBe('syncing');
    expect(statusOf(snapshotOf([local], { autoSync: true, lastSyncedAt: 1 }))).toBe('synced');
  });
});
