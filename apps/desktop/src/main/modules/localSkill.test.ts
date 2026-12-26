import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import type * as Os from 'node:os';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readLocalSkill } from './localSkill';

const { home } = vi.hoisted(() => ({ home: { dir: '' } }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof Os>()),
  homedir: () => home.dir,
}));

describe('readLocalSkill', () => {
  let skill: string;

  beforeEach(async () => {
    home.dir = await mkdtemp(path.join(tmpdir(), 'local-skill-'));
    skill = path.join(home.dir, '.claude', 'skills', 'deploy');
    await mkdir(path.join(skill, 'scripts'), { recursive: true });
    await writeFile(path.join(skill, 'SKILL.md'), '# Deploy');
    await writeFile(path.join(skill, 'scripts', 'run.sh'), 'ls');
  });

  afterEach(() => rm(home.dir, { force: true, recursive: true }));

  it('reads the files, without text for a binary one, and notices a change', async () => {
    await writeFile(path.join(skill, 'logo.png'), Buffer.from([1, 0, 2]));
    const before = await readLocalSkill(skill);
    expect(before.skillMd).toBe('# Deploy');
    expect(before.files).toEqual([{ path: 'logo.png' }, { content: 'ls', path: 'scripts/run.sh' }]);

    await writeFile(path.join(skill, 'scripts', 'run.sh'), 'ls -la');
    expect((await readLocalSkill(skill)).revision).not.toBe(before.revision);
  });

  it('opens nothing but a skill folder, and follows no link out of it', async () => {
    const secret = path.join(home.dir, 'secret.txt');
    await writeFile(secret, 'secret');
    await symlink(secret, path.join(skill, 'link.txt'));
    expect((await readLocalSkill(skill)).files).toEqual([
      { content: 'ls', path: 'scripts/run.sh' },
    ]);

    for (const dir of [
      home.dir,
      path.dirname(skill),
      path.join(skill, 'scripts'),
      `${skill}/../..`,
    ])
      await expect(readLocalSkill(dir)).rejects.toThrow('Not a skill folder');
  });
});
