import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { folderName, SkillSync } from '.';
import { SKILL_MD, type SkillFiles } from './package';
import type { PublishOptions, SkillLibrary } from './remote';
import { SyncState } from './state';
import { moveFolder } from './writeFolder';

const skillMd = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const encode = (files: Record<string, string>): SkillFiles =>
  new Map(Object.entries(files).map(([name, text]) => [name, new TextEncoder().encode(text)]));

/** The library as the server behaves: a version per publish, and a conflict on a stale base. */
class FakeLibrary implements SkillLibrary {
  readonly skills = new Map<string, { files: SkillFiles; name: string; version: number }>();
  readonly published: PublishOptions[] = [];

  list = async () => [...this.skills].map(([id, { name, version }]) => ({ id, name, version }));

  fetch = async (id: string) => ({ id, ...this.skills.get(id)! });

  publish: SkillLibrary['publish'] = async ({ files, name }, options) => {
    this.published.push(options);
    const id = options.id ?? `skill-${this.skills.size + 1}`;
    const existing = this.skills.get(id);
    if (existing && !options.force && options.baseVersion !== existing.version)
      throw Object.assign(new Error('newer version'), { data: { code: 'CONFLICT' } });
    const version = (existing?.version ?? 0) + 1;
    this.skills.set(id, { files, name, version });
    return { id, name, status: existing ? 'updated' : 'created', version };
  };

  /** An edit made in the app, or pushed from another computer. */
  edit(id: string, files: Record<string, string>) {
    const skill = this.skills.get(id)!;
    this.skills.set(id, { ...skill, files: encode(files), version: skill.version + 1 });
  }
}

describe('SkillSync', () => {
  let library: FakeLibrary;
  let homes: string[];

  const computer = async () => {
    const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'skill-sync-')));
    homes.push(home);
    const sync = new SkillSync({
      backupRoot: path.join(home, '.lobehub', 'skill-backups'),
      home,
      library,
      store: path.join(home, '.lobehub', 'skills'),
      state: new SyncState(path.join(home, '.lobehub', 'skill-sync'), 'test'),
    });
    const at = (...parts: string[]) => path.join(home, ...parts);
    const write = async (file: string, text: string) => {
      await mkdir(path.dirname(at(file)), { recursive: true });
      await writeFile(at(file), text);
    };
    const read = (file: string) => readFile(at(file), 'utf8');
    const states = async () =>
      Object.fromEntries((await sync.status()).map(({ name, state }) => [name, state]));
    return { at, read, states, sync, write };
  };

  beforeEach(() => {
    library = new FakeLibrary();
    homes = [];
  });

  afterEach(async () => {
    await Promise.all(homes.map((home) => rm(home, { force: true, recursive: true })));
  });

  it('carries a skill, its scripts and later edits from one computer to another and back', async () => {
    const laptop = await computer();
    const desktop = await computer();
    await desktop.write('.claude/settings.json', '{}');
    await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.write('.claude/skills/deploy/scripts/run.sh', '#!/bin/sh\necho hi\n');

    expect(await laptop.states()).toEqual({ deploy: 'local-only' });
    expect(await laptop.sync.push({ names: ['deploy'], note: 'first' })).toMatchObject([
      { action: 'pushed', version: 1 },
    ]);
    expect(library.published[0].note).toBe('first');

    expect(await desktop.states()).toEqual({ deploy: 'cloud-only' });
    expect(await desktop.sync.pull({ names: ['deploy'] })).toMatchObject([
      { action: 'pulled', version: 1 },
    ]);
    expect((await stat(desktop.at('.agents/skills/deploy/scripts/run.sh'))).mode & 0o111).toBe(
      0o111,
    );
    // Claude Code reads only its own folder, so it gets a link to the shared copy.
    expect((await lstat(desktop.at('.claude/skills/deploy'))).isSymbolicLink()).toBe(true);
    expect(await desktop.read('.claude/skills/deploy/SKILL.md')).toBe(skillMd('deploy', 'v1'));
    expect(await desktop.states()).toEqual({ deploy: 'synced' });

    await desktop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v2'));
    await rm(desktop.at('.agents/skills/deploy/scripts'), { recursive: true });
    expect(await desktop.states()).toEqual({ deploy: 'local-changes' });
    expect(await desktop.sync.sync()).toMatchObject([{ action: 'pushed', version: 2 }]);

    // What a skill never carries stays on the computer it was installed on.
    await laptop.write('.claude/skills/deploy/node_modules/dep/index.js', 'x');
    expect(await laptop.states()).toEqual({ deploy: 'cloud-changes' });
    expect(await laptop.sync.sync()).toMatchObject([{ action: 'pulled', version: 2 }]);
    expect(await laptop.read('.claude/skills/deploy/SKILL.md')).toBe(skillMd('deploy', 'v2'));
    expect(existsSync(laptop.at('.claude/skills/deploy/scripts'))).toBe(false);
    expect(existsSync(laptop.at('.claude/skills/deploy/node_modules/dep/index.js'))).toBe(true);
    expect(await laptop.sync.sync()).toMatchObject([{ action: 'unchanged', version: 2 }]);
  });

  it('downloads new library skills when asked to, and leaves a removed one removed', async () => {
    const laptop = await computer();
    const desktop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.write('.agents/skills/notes/SKILL.md', skillMd('notes', 'v1'));
    await laptop.sync.push({ all: true });
    await desktop.write('.agents/skills/notes/other.txt', 'not a skill');

    expect(await desktop.sync.sync()).toEqual([]);
    expect(await desktop.sync.sync({ includeNew: true })).toMatchObject([
      { action: 'pulled', name: 'deploy' },
      { action: 'conflict', code: 'folder-taken', name: 'notes' },
    ]);

    await rm(desktop.at('.agents/skills/deploy'), { recursive: true });
    expect(await desktop.sync.sync({ includeNew: true })).toMatchObject([
      { action: 'unchanged', name: 'deploy' },
      { action: 'conflict', name: 'notes' },
    ]);
    expect(existsSync(desktop.at('.agents/skills/deploy'))).toBe(false);

    // Asking for it by name is what gives it to the agents again.
    expect(await desktop.sync.pull({ names: ['deploy'] })).toMatchObject([{ action: 'linked' }]);
    expect(await desktop.read('.agents/skills/deploy/SKILL.md')).toContain('v1');
  });

  it('names the files that would stop an upload before it is tried', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.write('.agents/skills/deploy/.env', 'A=1');

    const [entry] = await laptop.sync.status();
    expect(entry.local?.description).toBe('About deploy');
    const shared = laptop.at('.agents/skills/deploy');
    expect(await laptop.sync.exposedFiles(entry)).toEqual(new Map([[shared, ['.env']]]));
    expect(await laptop.sync.push({ names: ['deploy'] })).toMatchObject([
      { action: 'blocked', code: 'credentials', files: ['.env'] },
    ]);

    // Also while a version has to be chosen first, since that uploads it.
    await library.publish(
      { files: encode({ [SKILL_MD]: skillMd('deploy', 'other') }), name: 'deploy' },
      {},
    );
    const [conflict] = await laptop.sync.status();
    expect(conflict.state).toBe('conflict');
    expect(await laptop.sync.exposedFiles(conflict)).toEqual(new Map([[shared, ['.env']]]));

    await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v2'));
    const [duplicate] = await laptop.sync.status();
    expect(duplicate.state).toBe('duplicate');
    expect(await laptop.sync.exposedFiles(duplicate)).toEqual(new Map([[shared, ['.env']]]));
  });

  describe('when both sides changed', () => {
    const conflicted = async () => {
      const laptop = await computer();
      await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.sync.push({ all: true });
      await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'mine'));
      library.edit('skill-1', { [SKILL_MD]: skillMd('deploy', 'theirs') });
      return laptop;
    };

    it('touches neither side on sync, push or pull', async () => {
      const laptop = await conflicted();

      for (const outcomes of [
        await laptop.sync.sync(),
        await laptop.sync.push({ names: ['deploy'] }),
        await laptop.sync.pull({ names: ['deploy'] }),
      ])
        expect(outcomes).toMatchObject([{ action: 'conflict' }]);

      expect(await laptop.read('.agents/skills/deploy/SKILL.md')).toContain('mine');
      expect(library.skills.get('skill-1')?.version).toBe(2);
    });

    it('backs the folder up before a forced pull gives its changes up', async () => {
      const laptop = await conflicted();

      const [outcome] = await laptop.sync.pull({ force: true, names: ['deploy'] });

      expect(await laptop.read('.agents/skills/deploy/SKILL.md')).toContain('theirs');
      expect(await readFile(path.join(outcome.backup!, SKILL_MD), 'utf8')).toContain('mine');
      expect(await laptop.states()).toEqual({ deploy: 'synced' });
    });

    it('publishes on top of the library’s version on a forced push', async () => {
      const laptop = await conflicted();

      expect(await laptop.sync.push({ force: true, names: ['deploy'] })).toMatchObject([
        { action: 'pushed', version: 3 },
      ]);
      expect(await laptop.states()).toEqual({ deploy: 'synced' });
    });
  });

  it('links a copy that is already the same, and refuses a different skill of that name', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.sync.push({ all: true });

    const same = await computer();
    await same.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    expect(await same.sync.pull({ all: true })).toMatchObject([{ action: 'unchanged' }]);
    library.edit('skill-1', { [SKILL_MD]: skillMd('deploy', 'v2') });
    expect(await same.states()).toEqual({ deploy: 'cloud-changes' });

    const different = await computer();
    await different.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'unrelated'));
    expect(await different.sync.pull({ all: true })).toMatchObject([{ action: 'conflict' }]);
    expect(await different.sync.push({ all: true })).toMatchObject([{ action: 'conflict' }]);
    expect(await different.sync.push({ names: ['deploy'] })).toMatchObject([
      { action: 'conflict' },
    ]);
    expect(await different.read('.claude/skills/deploy/SKILL.md')).toContain('unrelated');
  });

  it('never carries a deletion over to the other side', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.write('.agents/skills/review/SKILL.md', skillMd('review', 'v1'));
    await laptop.sync.push({ all: true });
    await rm(laptop.at('.agents/skills/deploy'), { recursive: true });
    library.skills.delete('skill-2');

    expect(await laptop.states()).toEqual({
      deploy: 'missing-locally',
      review: 'deleted-in-cloud',
    });
    expect(await laptop.sync.sync()).toMatchObject([{ action: 'skipped' }, { action: 'skipped' }]);
    expect(await laptop.sync.push({ all: true })).toMatchObject([{ action: 'skipped' }]);
    expect(library.skills.size).toBe(1);
    expect(existsSync(laptop.at('.agents/skills/review/SKILL.md'))).toBe(true);

    // Asking for it by name is what brings it back.
    expect(await laptop.sync.pull({ names: ['deploy'] })).toMatchObject([{ action: 'pulled' }]);
    expect(await laptop.sync.push({ names: ['review'] })).toMatchObject([{ action: 'pushed' }]);
    expect(await laptop.states()).toEqual({ deploy: 'synced', review: 'synced' });
  });

  it('uploads nothing that holds a key until told to', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.write('.agents/skills/deploy/config.json', `{"k":"ghp_${'a1'.repeat(18)}"}`);

    const [blocked] = await laptop.sync.push({ all: true });
    expect(blocked).toMatchObject({ action: 'blocked' });
    expect(blocked.reason).toContain('config.json');
    expect(blocked.reason).not.toContain('ghp_');
    expect(library.skills.size).toBe(0);

    expect(await laptop.sync.push({ all: true, allowSecrets: true })).toMatchObject([
      { action: 'pushed' },
    ]);
  });

  it('takes a skill kept in a project only by name, and never writes back into the project', async () => {
    const laptop = await computer();
    await laptop.write('project/skills/dc/SKILL.md', skillMd('dc', 'v1'));
    await mkdir(laptop.at('.claude/skills'), { recursive: true });
    await symlink(laptop.at('project/skills/dc'), laptop.at('.claude/skills/dc'));

    expect(await laptop.sync.push({ all: true })).toMatchObject([{ action: 'skipped' }]);
    expect(await laptop.sync.push({ names: ['dc'] })).toMatchObject([{ action: 'pushed' }]);
    library.edit('skill-1', { [SKILL_MD]: skillMd('dc', 'v2') });
    expect(await laptop.sync.sync()).toMatchObject([{ action: 'skipped' }]);
    expect(await laptop.read('project/skills/dc/SKILL.md')).toContain('v1');
  });

  it.each(['its name', 'its folder'])(
    'leaves a project alone after its link is removed, when it was pushed by %s',
    async (by) => {
      const laptop = await computer();
      const project = laptop.at('project/skills/dc');
      await laptop.write('project/skills/dc/SKILL.md', skillMd('dc', 'v1'));
      await mkdir(laptop.at('.claude/skills'), { recursive: true });
      await symlink(project, laptop.at('.claude/skills/dc'));
      await laptop.sync.push({ names: [by === 'its name' ? 'dc' : project] });

      await rm(laptop.at('.claude/skills/dc'));
      library.edit('skill-1', { [SKILL_MD]: skillMd('dc', 'v2') });

      expect(await laptop.states()).toEqual({ dc: 'missing-locally' });
      expect(await laptop.sync.sync()).toMatchObject([{ action: 'skipped' }]);
      // Asking for it installs a copy of its own.
      expect(await laptop.sync.pull({ force: true, names: ['dc'] })).toMatchObject([
        { action: 'pulled' },
      ]);
      expect(await laptop.read('.agents/skills/dc/SKILL.md')).toContain('v2');
      expect(await laptop.read('project/skills/dc/SKILL.md')).toContain('v1');
    },
  );

  it('does not write an edit of another copy into the project', async () => {
    const laptop = await computer();
    await laptop.write('project/skills/dc/SKILL.md', skillMd('dc', 'v1'));
    await mkdir(laptop.at('.claude/skills'), { recursive: true });
    await symlink(laptop.at('project/skills/dc'), laptop.at('.claude/skills/dc'));
    await laptop.sync.push({ names: ['dc'] });
    await laptop.write('.agents/skills/dc/SKILL.md', skillMd('dc', 'v1'));
    await laptop.sync.sync();

    await laptop.write('.agents/skills/dc/SKILL.md', skillMd('dc', 'v2'));
    expect(await laptop.sync.sync()).toMatchObject([{ action: 'pushed', version: 2 }]);
    expect(await laptop.read('project/skills/dc/SKILL.md')).toContain('v1');
  });

  it('leaves out what Claude Code downloads itself, and counts a linked skill once', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.write('.claude/skills/synced/SKILL.md', skillMd('synced', 'theirs'));
    await laptop.write('.claude/skills/synced/account/pdf/SKILL.md', skillMd('pdf', 'theirs'));
    await symlink('../../.agents/skills/deploy', laptop.at('.claude/skills/deploy'));

    expect(await laptop.states()).toEqual({ deploy: 'local-only' });
  });

  it('asks which folder is meant when two different skills share a name', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'one'));
    await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'two'));

    expect(await laptop.sync.push({ all: true })).toMatchObject([{ action: 'conflict' }]);
    expect(await laptop.sync.push({ names: [laptop.at('.claude/skills/deploy')] })).toMatchObject([
      { action: 'pushed' },
    ]);
    expect(new TextDecoder().decode(library.skills.get('skill-1')!.files.get(SKILL_MD))).toContain(
      'two',
    );
  });

  it('changes nothing on a dry run', async () => {
    const laptop = await computer();
    const desktop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));

    expect(await laptop.sync.push({ all: true, dryRun: true })).toMatchObject([
      { action: 'pushed', dryRun: true },
    ]);
    expect(library.skills.size).toBe(0);
    await laptop.sync.push({ all: true });
    expect(await desktop.sync.pull({ all: true, dryRun: true })).toMatchObject([
      { action: 'pulled', dryRun: true },
    ]);
    expect(existsSync(desktop.at('.agents'))).toBe(false);
  });

  it('links nothing on a dry run, even a copy that already matches', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.sync.push({ all: true });
    const desktop = await computer();
    await desktop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));

    await desktop.sync.pull({ all: true, dryRun: true });
    await desktop.sync.push({ all: true, dryRun: true });

    expect(existsSync(desktop.at('.lobehub/skill-sync'))).toBe(false);
    expect(await desktop.sync.sync()).toEqual([]);
  });

  describe('when a skill has a folder per agent', () => {
    const AGENTS = '.agents/skills/deploy/SKILL.md';
    const CLAUDE = '.claude/skills/deploy/SKILL.md';
    const twoFolders = async () => {
      const laptop = await computer();
      await laptop.write(AGENTS, skillMd('deploy', 'v1'));
      await laptop.write(CLAUDE, skillMd('deploy', 'v1'));
      await laptop.sync.push({ all: true });
      return laptop;
    };

    it('updates each of them from the library', async () => {
      const laptop = await twoFolders();
      library.edit('skill-1', { [SKILL_MD]: skillMd('deploy', 'v2') });

      expect(await laptop.sync.sync()).toMatchObject([{ action: 'pulled', version: 2 }]);
      expect(await laptop.read(AGENTS)).toContain('v2');
      expect(await laptop.read(CLAUDE)).toContain('v2');
      expect(await laptop.sync.sync()).toMatchObject([{ action: 'unchanged' }]);
    });

    it('pushes an edit made in either, and gives it to the other', async () => {
      const laptop = await twoFolders();
      await laptop.write(CLAUDE, skillMd('deploy', 'v2'));

      expect(await laptop.sync.sync()).toMatchObject([{ action: 'pushed', version: 2 }]);
      expect(await laptop.read(AGENTS)).toContain('v2');
      expect(await laptop.states()).toEqual({ deploy: 'synced' });
    });

    it('asks when both were edited differently', async () => {
      const laptop = await twoFolders();
      await laptop.write(AGENTS, skillMd('deploy', 'one'));
      await laptop.write(CLAUDE, skillMd('deploy', 'two'));

      expect(await laptop.sync.sync()).toMatchObject([{ action: 'conflict' }]);
      expect(library.skills.get('skill-1')?.version).toBe(1);
    });

    it('never uploads or overwrites a different skill that turns up under the name', async () => {
      const laptop = await computer();
      await laptop.write(AGENTS, skillMd('deploy', 'v1'));
      await laptop.sync.push({ all: true });
      await laptop.write(CLAUDE, skillMd('deploy', 'unrelated'));
      library.edit('skill-1', { [SKILL_MD]: skillMd('deploy', 'v2') });

      const outcomes = await laptop.sync.sync();
      expect(outcomes).toMatchObject([{ action: 'pulled' }, { action: 'skipped' }]);
      expect(outcomes[1].reason).toContain('.claude/skills/deploy');
      expect(await laptop.read(AGENTS)).toContain('v2');
      expect(await laptop.read(CLAUDE)).toContain('unrelated');
      expect(library.skills.get('skill-1')?.version).toBe(2);
    });
  });

  describe('when the linked folder is gone', () => {
    const removed = async (body: string) => {
      const laptop = await computer();
      await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.sync.push({ all: true });
      await rm(laptop.at('.agents/skills/deploy'), { recursive: true });
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', body));
      return laptop;
    };

    it('follows it to another agent’s folder by its content', async () => {
      const laptop = await removed('v1');
      library.edit('skill-1', { [SKILL_MD]: skillMd('deploy', 'v2') });

      expect(await laptop.sync.sync()).toMatchObject([{ action: 'pulled' }]);
      expect(await laptop.read('.claude/skills/deploy/SKILL.md')).toContain('v2');
    });

    it('does not take a different skill of that name for it', async () => {
      const laptop = await removed('unrelated');

      for (const outcomes of [
        await laptop.sync.sync(),
        await laptop.sync.push({}),
        await laptop.sync.pull({}),
        await laptop.sync.push({ names: ['deploy'] }),
      ])
        expect(outcomes).toMatchObject([{ action: 'conflict' }]);
      expect(library.skills.get('skill-1')?.version).toBe(1);

      expect(await laptop.sync.pull({ force: true, names: ['deploy'] })).toMatchObject([
        { action: 'pulled', backup: expect.any(String) },
      ]);
      expect(await laptop.states()).toEqual({ deploy: 'synced' });
    });
  });

  describe('when agents are switched one by one', () => {
    /** Every agent `lh` knows, so each has its config folder. */
    const withAgents = async (...configDirs: string[]) => {
      const laptop = await computer();
      for (const dir of configDirs) await mkdir(laptop.at(dir), { recursive: true });
      const on = async (name = 'deploy') => {
        const entry = (await laptop.sync.status()).find((item) => item.name === name)!;
        return (await laptop.sync.accessOf(entry)).flatMap(({ id, on }) => (on ? id : []));
      };
      return { ...laptop, on };
    };
    const published = () => {
      library.skills.set('skill-1', {
        files: encode({ [SKILL_MD]: skillMd('deploy', 'v1') }),
        name: 'deploy',
        version: 1,
      });
    };

    it('downloads a skill for the agents asked for and no others', async () => {
      published();
      const laptop = await withAgents('.claude', '.codex', '.gemini');

      expect(await laptop.sync.link(['deploy'], ['codex'])).toMatchObject([{ action: 'pulled' }]);
      expect(await laptop.on()).toEqual(['codex']);
      expect(existsSync(laptop.at('.agents/skills/deploy'))).toBe(false);

      expect(await laptop.sync.link(['deploy'], ['codex', 'claude-code'])).toMatchObject([
        { action: 'linked' },
      ]);
      expect(await laptop.on()).toEqual(['claude-code', 'codex']);

      // One copy behind both links: an update reaches them together.
      library.edit('skill-1', { [SKILL_MD]: skillMd('deploy', 'v2') });
      await laptop.sync.sync();
      expect(await laptop.read('.claude/skills/deploy/SKILL.md')).toContain('v2');
      expect(await laptop.read('.codex/skills/deploy/SKILL.md')).toContain('v2');
    });

    it('hands out no other skill of the same name', async () => {
      published();
      const laptop = await withAgents('.claude', '.codex');
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'my own'));

      expect(await laptop.sync.link(['skill-1'], ['codex'])).toMatchObject([
        { action: 'conflict', code: 'different-skill' },
      ]);
      expect(await laptop.on()).toEqual(['claude-code']);

      // Choosing the library's version for an agent gives it to that agent too.
      expect(
        await laptop.sync.pull({ agents: ['codex'], force: true, names: ['skill-1'] }),
      ).toMatchObject([{ action: 'pulled' }]);
      expect(await laptop.on()).toEqual(['claude-code', 'codex']);
      expect(await laptop.read('.codex/skills/deploy/SKILL.md')).toContain('v1');
    });

    it('downloads nothing by itself that no agent here was to have', async () => {
      published();
      const laptop = await withAgents('.claude', '.codex');

      // One of two says nothing about the other.
      expect(await laptop.sync.unlink(['skill-1'], ['codex'])).toMatchObject([
        { action: 'skipped' },
      ]);
      expect(await laptop.sync.unlink(['skill-1'], ['claude-code', 'codex'])).toMatchObject([
        { action: 'unlinked' },
      ]);
      expect(await laptop.sync.sync({ includeNew: true })).toEqual([]);
      expect(await laptop.states()).toEqual({ deploy: 'cloud-only' });

      await laptop.sync.link(['skill-1'], ['codex']);
      expect(await laptop.on()).toEqual(['codex']);
      library.edit('skill-1', { [SKILL_MD]: skillMd('deploy', 'v2') });
      expect(await laptop.sync.sync({ includeNew: true })).toMatchObject([{ action: 'pulled' }]);
    });

    it('takes nothing away when only absent skills are meant', async () => {
      published();
      const laptop = await withAgents('.claude', '.codex');
      const decline = () =>
        laptop.sync.unlink(['skill-1'], ['claude-code', 'codex'], { onlyAbsent: true });

      // A folder of that name, the library's skill or not, is somebody's already.
      for (const body of ['my own', 'v1']) {
        await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', body));
        expect(await decline()).toMatchObject([{ action: 'unchanged' }]);
        expect(await laptop.on()).toEqual(['claude-code']);
      }

      await rm(laptop.at('.claude/skills/deploy'), { recursive: true });
      expect(await decline()).toMatchObject([{ action: 'unlinked' }]);
      expect(await laptop.sync.sync({ includeNew: true })).toEqual([]);
    });

    it('keeps the links in a folder working when the folder moves', async () => {
      const laptop = await withAgents('.claude', '.codex');
      const shared = '.agents/skills/deploy';
      await laptop.write(`${shared}/SKILL.md`, skillMd('deploy', 'v1'));
      await laptop.write(`${shared}/scripts/run.sh`, 'run');
      await laptop.write('.agents/common.md', 'common');
      await symlink(laptop.at(shared, 'scripts/run.sh'), laptop.at(shared, 'absolute.sh'));
      await symlink(laptop.at(shared, 'scripts'), laptop.at(shared, 'bin'));
      await symlink('../deploy/scripts/run.sh', laptop.at(shared, 'around.sh'));
      await symlink('scripts/run.sh', laptop.at(shared, 'inside.sh'));
      await symlink('../../common.md', laptop.at(shared, 'common.md'));
      await symlink('nowhere', laptop.at(shared, 'dangling'));
      await laptop.write('.agents/releases/v1/config', 'v1');
      await laptop.write('.agents/releases/v2/config', 'v2');
      await symlink('v1', laptop.at('.agents/releases/current'));
      await symlink('../../releases/current/config', laptop.at(shared, 'config'));
      await symlink(laptop.at(shared, 'config'), laptop.at(shared, 'config-again'));
      // The store has the name already, so the folder gets another one there.
      await mkdir(laptop.at('.lobehub/skills/deploy'), { recursive: true });

      expect(await laptop.sync.unlink(['deploy'], ['claude-code', 'codex'])).toMatchObject([
        { action: 'unlinked' },
      ]);

      const moved = '.lobehub/skills/deploy-2';
      expect(existsSync(laptop.at(shared))).toBe(false);
      for (const file of ['absolute.sh', 'around.sh', 'bin/run.sh', 'inside.sh'])
        expect(await laptop.read(`${moved}/${file}`)).toBe('run');
      expect(await laptop.read(`${moved}/common.md`)).toBe('common');
      expect(await readlink(laptop.at(moved, 'inside.sh'))).toBe('scripts/run.sh');
      expect(await readlink(laptop.at(moved, 'dangling'))).toBe('nowhere');
      // One that leads through a link elsewhere still follows it.
      await rm(laptop.at('.agents/releases/current'));
      await symlink('v2', laptop.at('.agents/releases/current'));
      for (const file of ['config', 'config-again'])
        expect(await laptop.read(`${moved}/${file}`)).toBe('v2');
    });

    it('takes one agent off the shared folder and leaves the others their skill', async () => {
      const laptop = await withAgents('.claude', '.codex', '.gemini');
      await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.write('.agents/skills/deploy/node_modules/dep/index.js', 'x');
      await laptop.sync.push({ all: true });
      await laptop.sync.link(['deploy'], ['claude-code']);

      expect(await laptop.sync.unlink(['deploy'], ['codex'])).toMatchObject([
        { action: 'unlinked' },
      ]);

      expect(await laptop.on()).toEqual(['claude-code', 'gemini-cli']);
      expect(await laptop.states()).toEqual({ deploy: 'synced' });
      expect(existsSync(laptop.at('.agents/skills/deploy'))).toBe(false);
      // The folder moved as it was, and the link that led to it followed.
      expect(await laptop.read('.claude/skills/deploy/node_modules/dep/index.js')).toBe('x');
      expect(await laptop.sync.sync()).toMatchObject([{ action: 'unchanged' }]);
      await laptop.write('.gemini/skills/deploy/SKILL.md', skillMd('deploy', 'v2'));
      expect(await laptop.sync.sync()).toMatchObject([{ action: 'pushed', version: 2 }]);
    });

    it('keeps a skill no agent has, and gives it back', async () => {
      const laptop = await withAgents('.claude');
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));

      await laptop.sync.unlink(['deploy'], ['claude-code']);
      expect(await laptop.on()).toEqual([]);
      expect(await laptop.states()).toEqual({ deploy: 'local-only' });

      await laptop.sync.link(['deploy'], ['claude-code']);
      expect(await laptop.on()).toEqual(['claude-code']);
      expect(await laptop.read('.claude/skills/deploy/SKILL.md')).toContain('v1');
    });

    it('does not pretend to switch Cursor off while it reads what Claude Code has', async () => {
      const laptop = await withAgents('.claude', '.cursor');
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));

      const [entry] = await laptop.sync.status();
      expect(await laptop.sync.accessOf(entry)).toEqual([
        { id: 'claude-code', moves: true, on: true },
        { id: 'cursor', lockedBy: 'claude-code', on: true },
      ]);
      expect(await laptop.sync.unlink(['deploy'], ['cursor'])).toMatchObject([
        { action: 'blocked', code: 'followed' },
      ]);
      expect(await laptop.sync.unlink(['deploy'], ['claude-code', 'cursor'])).toMatchObject([
        { action: 'unlinked' },
      ]);
      expect(await laptop.on()).toEqual([]);
    });

    it('refuses when two agents share one folder on disk', async () => {
      const laptop = await withAgents('.claude', '.codex');
      await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await symlink(laptop.at('.agents/skills'), laptop.at('.claude/skills'));

      expect(await laptop.sync.unlink(['deploy'], ['codex'])).toMatchObject([
        { action: 'blocked', code: 'followed' },
      ]);
      expect(await laptop.sync.unlink(['deploy'], ['claude-code'])).toMatchObject([
        { action: 'unlinked' },
      ]);
      expect(await laptop.on()).toEqual(['codex']);
    });

    it('removes only the link of a skill kept in a project', async () => {
      const laptop = await withAgents('.claude');
      await laptop.write('project/skills/dc/SKILL.md', skillMd('dc', 'v1'));
      await mkdir(laptop.at('.claude/skills'), { recursive: true });
      await symlink(laptop.at('project/skills/dc'), laptop.at('.claude/skills/dc'));

      await laptop.sync.unlink(['dc'], ['claude-code']);
      expect(await laptop.on('dc')).toEqual([]);
      expect(await laptop.read('project/skills/dc/SKILL.md')).toContain('v1');

      await laptop.sync.link(['dc'], ['claude-code']);
      expect(await laptop.on('dc')).toEqual(['claude-code']);
    });

    it('never loses an edit that only one of two copies has', async () => {
      const laptop = await withAgents('.claude', '.codex');
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.write('.codex/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.sync.push({ all: true });
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'edited'));

      await laptop.sync.unlink(['deploy'], ['claude-code']);
      expect(await laptop.on()).toEqual(['codex']);
      expect(await laptop.sync.sync()).toMatchObject([{ action: 'pushed', version: 2 }]);
      expect(await laptop.read('.codex/skills/deploy/SKILL.md')).toContain('edited');
    });

    it('replaces nothing that already has the name, and changes nothing on a dry run', async () => {
      published();
      const laptop = await withAgents('.claude', '.codex');
      await laptop.write('.codex/skills/deploy/notes.txt', 'mine');

      expect(await laptop.sync.link(['deploy'], ['codex'])).toMatchObject([
        { action: 'conflict', code: 'folder-taken' },
      ]);
      expect(await laptop.sync.link(['deploy'], ['claude-code'], { dryRun: true })).toMatchObject([
        { action: 'pulled', dryRun: true },
      ]);
      expect(await laptop.states()).toEqual({ deploy: 'cloud-only' });
      await expect(laptop.sync.link(['deploy'], ['cursor'])).rejects.toThrow('Not found');
    });
  });

  describe('when a skill is removed from this computer', () => {
    const two = async () => {
      const laptop = await computer();
      await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'one'));
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'two'));
      return laptop;
    };

    it('takes away the one folder given, and settles which skill the name means', async () => {
      const laptop = await two();
      expect(await laptop.states()).toEqual({ deploy: 'duplicate' });

      const [outcome] = await laptop.sync.remove([laptop.at('.claude/skills/deploy')]);
      expect(outcome).toMatchObject({ action: 'removed', name: 'deploy' });
      expect(await readFile(path.join(outcome.backup!, SKILL_MD), 'utf8')).toContain('two');
      expect(existsSync(laptop.at('.claude/skills/deploy'))).toBe(false);
      expect(await laptop.read('.agents/skills/deploy/SKILL.md')).toContain('one');
      expect(await laptop.states()).toEqual({ deploy: 'local-only' });
    });

    it('takes away all of them by name, and keeps each', async () => {
      const laptop = await two();
      expect(await laptop.sync.remove(['deploy'], { dryRun: true })).toMatchObject([
        { action: 'removed', dryRun: true },
      ]);
      expect(await laptop.states()).toEqual({ deploy: 'duplicate' });

      expect(await laptop.sync.remove(['deploy'])).toMatchObject([{ action: 'removed' }]);
      expect(await laptop.states()).toEqual({});
      expect(await readdir(laptop.at('.lobehub/skill-backups'))).toHaveLength(2);
    });

    it('does not download it again by itself, and does when asked', async () => {
      const laptop = await computer();
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.sync.push({ all: true });
      const [outcome] = await laptop.sync.remove(['deploy']);
      expect(outcome.backup).toContain('skill-backups');

      expect(await laptop.sync.sync({ includeNew: true })).toEqual([]);
      expect(await laptop.states()).toEqual({ deploy: 'cloud-only' });
      expect(library.skills.size).toBe(1);

      expect(await laptop.sync.pull({ names: ['deploy'] })).toMatchObject([{ action: 'pulled' }]);
      expect(await laptop.states()).toEqual({ deploy: 'synced' });
    });

    it('removes a link of every agent, and nothing of the project it leads to', async () => {
      const laptop = await computer();
      await laptop.write('project/skills/dc/SKILL.md', skillMd('dc', 'v1'));
      for (const folder of ['.agents/skills', '.claude/skills']) {
        await mkdir(laptop.at(folder), { recursive: true });
        await symlink(laptop.at('project/skills/dc'), laptop.at(folder, 'dc'));
      }

      const [outcome] = await laptop.sync.remove([laptop.at('.claude/skills/dc')]);
      expect(outcome).toMatchObject({ action: 'removed', backup: undefined });
      expect(await laptop.states()).toEqual({});
      expect(await laptop.read('project/skills/dc/SKILL.md')).toContain('v1');
    });

    it('stops following a folder that was pushed from elsewhere, and leaves it', async () => {
      const laptop = await computer();
      await laptop.write('project/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.sync.push({ names: [laptop.at('project/deploy')] });
      expect(await laptop.states()).toEqual({ deploy: 'synced' });

      await laptop.sync.remove(['deploy']);
      expect(await laptop.states()).toEqual({ deploy: 'cloud-only' });
      expect(await laptop.read('project/deploy/SKILL.md')).toContain('v1');
    });

    it('keeps following the copy that is left', async () => {
      const laptop = await computer();
      await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
      await laptop.sync.push({ all: true });

      await laptop.sync.remove([laptop.at('.agents/skills/deploy')]);
      await laptop.write('.claude/skills/deploy/SKILL.md', skillMd('deploy', 'v2'));
      expect(await laptop.sync.sync()).toMatchObject([{ action: 'pushed', version: 2 }]);
    });

    it('touches nothing for a path that is no skill here', async () => {
      const laptop = await two();
      await expect(laptop.sync.remove(['deploy', laptop.at('nowhere')])).rejects.toThrow(
        'not a skill on this computer',
      );
      expect(await laptop.states()).toEqual({ deploy: 'duplicate' });
    });
  });

  it('keeps the links of two commands that run at once', async () => {
    const laptop = await computer();
    const names = Array.from({ length: 8 }, (_, index) => `skill-${index}`);
    const root = laptop.at('.lobehub', 'skill-sync');
    const link = `
      import { SyncState } from ${JSON.stringify(path.join(import.meta.dirname, 'state.ts'))};
      const id = process.argv[1];
      new SyncState(${JSON.stringify(root)}, 'test').save({ dir: id, fingerprint: 'f', id, name: id, version: 1 });
    `;
    await Promise.all(names.map((name) => promisify(execFile)('bun', ['-e', link, name])));

    expect(
      new SyncState(root, 'test')
        .list()
        .map(({ id }) => id)
        .sort(),
    ).toEqual(names);
  });

  it('lets a folder it cannot read stop only that skill', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/good/SKILL.md', skillMd('good', 'v1'));
    await laptop.write('.agents/skills/huge/SKILL.md', skillMd('huge', 'v1'));
    await laptop.sync.push({ all: true });
    library.edit('skill-1', { [SKILL_MD]: skillMd('good', 'v2') });
    await laptop.write('.agents/skills/huge/model.bin', '');
    await truncate(laptop.at('.agents/skills/huge/model.bin'), 129 * 1024 * 1024);

    expect(await laptop.states()).toEqual({ good: 'cloud-changes', huge: 'unreadable' });
    expect(await laptop.sync.pull({ names: ['good'] })).toMatchObject([{ action: 'pulled' }]);
    const outcomes = await laptop.sync.sync();
    expect(outcomes).toMatchObject([{ action: 'unchanged' }, { action: 'failed' }]);
    expect(outcomes[1].reason).toContain('larger than 128 MB');
  });

  it('claims no base version for a skill the library no longer has', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/deploy/SKILL.md', skillMd('deploy', 'v1'));
    await laptop.sync.push({ all: true });
    library.skills.clear();

    await laptop.sync.push({ names: ['deploy'] });
    expect(library.published.at(-1)).toMatchObject({ baseVersion: undefined, id: undefined });
  });

  it('reports one failure and carries on with the rest', async () => {
    const laptop = await computer();
    await laptop.write('.agents/skills/a/SKILL.md', skillMd('a', 'v1'));
    await laptop.write('.agents/skills/b/SKILL.md', skillMd('b', 'v1'));
    const { publish } = library;
    library.publish = async (skill, options) => {
      if (skill.name === 'a') throw new Error('storage is down');
      return publish(skill, options);
    };

    expect(await laptop.sync.push({ all: true })).toMatchObject([
      { action: 'failed', reason: 'storage is down' },
      { action: 'pushed' },
    ]);
  });
});

describe('moveFolder', () => {
  const { platform } = process;
  const pretend = (value: string) => Object.defineProperty(process, 'platform', { value });
  afterEach(() => pretend(platform));

  it('sets junctions again where the folder ends up, as they take no relative target', async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'skill-move-')));
    const [from, to] = [path.join(root, 'from'), path.join(root, 'store', 'to')];
    await mkdir(path.join(from, 'lib'), { recursive: true });
    await writeFile(path.join(from, 'lib', 'run.js'), 'run');
    await symlink(path.join(from, 'lib'), path.join(from, 'linked'));

    pretend('win32');
    await moveFolder(from, to);

    expect(await readlink(path.join(to, 'linked'))).toBe(path.join(to, 'lib'));
    expect(await readFile(path.join(to, 'linked', 'run.js'), 'utf8')).toBe('run');
    await rm(root, { force: true, recursive: true });
  });
});

describe('folderName', () => {
  it.each([
    ['Quota Check', 'quota-check'],
    ['../../etc/passwd', 'etc-passwd'],
    ['数据 分析', '数据-分析'],
    ['...', 'skill'],
  ])('turns %s into %s', (name, expected) => {
    expect(folderName(name)).toBe(expected);
  });
});
