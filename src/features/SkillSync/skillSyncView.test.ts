import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { describe, expect, it } from 'vitest';

import {
  findLocalSkill,
  librarySkillView,
  localSkillPath,
  localSkillView,
  skillEntryPath,
  skillVersionOptions,
  uploadableDirs,
} from './skillSyncView';

const entry = (patch: Partial<SkillSyncEntry>): SkillSyncEntry => ({
  dir: '/home/me/.agents/skills/deploy',
  name: 'deploy',
  state: 'local-only',
  ...patch,
});

describe('librarySkillView', () => {
  const view = (patch: Partial<SkillSyncEntry>, autoSync = true) =>
    librarySkillView(entry({ id: 's1', ...patch }), { autoSync });

  it('says nothing while the automatic sync has it covered', () => {
    expect(librarySkillView(undefined, { autoSync: true })).toEqual({});
    expect(view({ state: 'synced' })).toEqual({});
    expect(view({ state: 'local-changes' })).toEqual({});
    expect(view({ state: 'cloud-changes' })).toEqual({});
  });

  it('offers the direction it changed in while the sync is manual', () => {
    expect(view({ state: 'local-changes' }, false)).toMatchObject({ action: 'upload' });
    expect(view({ state: 'cloud-changes' }, false)).toMatchObject({ action: 'download' });
    expect(view({ state: 'synced' }, false)).toEqual({});
  });

  it('asks for a decision on a conflict, a possible key and an unreadable folder', () => {
    expect(view({ state: 'conflict' })).toMatchObject({ action: 'choose', warning: true });
    expect(view({ credentialFiles: ['.env'], state: 'local-changes' })).toEqual({
      action: 'confirmKeys',
      note: { file: '.env', key: 'credentials' },
      warning: true,
    });
    expect(view({ problem: 'EACCES', state: 'unreadable' })).toMatchObject({
      note: { key: 'unreadable', reason: 'EACCES' },
    });
  });

  it('shows why the last run left a skill behind, until the skill is in step again', () => {
    const problem = { action: 'conflict', code: 'folder-taken', name: 'deploy' } as const;
    const at = (state: SkillSyncEntry['state']) =>
      librarySkillView(entry({ id: 's1', state }), { autoSync: true, problem });
    expect(at('cloud-only')).toMatchObject({ note: { key: 'folderTaken' }, warning: true });
    expect(at('synced')).toEqual({});
  });
});

describe('localSkillView', () => {
  it('does not offer to upload a folder whose name the library already follows elsewhere', () => {
    expect(
      localSkillView(entry({ id: 's1', shadows: '/other/deploy', state: 'conflict' })),
    ).toEqual({ action: 'openFolder', note: { key: 'sameName' } });
  });

  it('leaves what needs a look out of "upload all"', () => {
    expect(
      uploadableDirs([
        entry({ dir: '/a' }),
        entry({ credentialFiles: ['.env'], dir: '/b' }),
        entry({ dir: '/c', linkTarget: '/code/c' }),
        entry({ dir: '/d', state: 'deleted-in-cloud' }),
        entry({ duplicates: ['/e', '/f'], state: 'duplicate' }),
      ]),
    ).toEqual(['/a']);
  });
});

describe('skillVersionOptions', () => {
  it('offers the library version only when there is one', () => {
    expect(skillVersionOptions(entry({ id: 's1', state: 'conflict' }))).toEqual([
      { key: 'cloud' },
      { dir: '/home/me/.agents/skills/deploy', key: '/home/me/.agents/skills/deploy' },
    ]);
    expect(
      skillVersionOptions(entry({ dir: undefined, duplicates: ['/a', '/b'], state: 'duplicate' })),
    ).toEqual([
      { dir: '/a', key: '/a' },
      { dir: '/b', key: '/b' },
    ]);
    expect(skillVersionOptions(entry({ id: 's1', state: 'synced' }))).toEqual([]);
  });
});

describe('page addresses', () => {
  const duplicate = entry({
    dir: undefined,
    duplicates: ['/home/me/.agents/skills/notes', '/home/me/.claude/skills/notes'],
    name: 'notes',
    state: 'duplicate',
  });

  it('finds the folder an address names, on Windows too', () => {
    expect(localSkillPath('C:\\Users\\me\\.codex\\skills\\my skill')).toBe(
      '/skills/local/codex/my%20skill',
    );
    expect(findLocalSkill([entry({}), duplicate], { name: 'notes', source: 'claude' })).toEqual({
      dir: '/home/me/.claude/skills/notes',
      entry: duplicate,
    });
    expect(findLocalSkill([duplicate], { name: 'notes', source: 'codex' })).toBeUndefined();
  });

  it('leads to the library only for a skill the library has', () => {
    expect(skillEntryPath(entry({ id: 's1', state: 'conflict' }))).toBe('/skills/library/s1');
    expect(skillEntryPath(entry({ id: 's1', shadows: '/other' }))).toBe(
      '/skills/local/agents/deploy',
    );
    expect(skillEntryPath(duplicate)).toBe('/skills/local/agents/notes');
  });
});
