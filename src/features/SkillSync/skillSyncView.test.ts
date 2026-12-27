import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { describe, expect, it } from 'vitest';

import {
  librarySkillView,
  localSkillView,
  skillRootLabel,
  skillVersionOptions,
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

describe('skillRootLabel', () => {
  it('names the agent folder, on Windows too', () => {
    expect(skillRootLabel('/home/me/.claude/skills/notes')).toBe('~/.claude');
    expect(skillRootLabel('C:\\Users\\me\\.codex\\skills\\my skill')).toBe('~/.codex');
  });
});
