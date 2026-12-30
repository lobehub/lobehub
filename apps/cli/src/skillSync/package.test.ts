import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  currentSkillMd,
  findCredentialFiles,
  fingerprint,
  readFrontMatter,
  readSkillFolder,
  type SkillFiles,
  unzipSkill,
  zipSkill,
} from './package';
import { writeSkillFolder } from './writeFolder';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (content?: Uint8Array) => new TextDecoder().decode(content);
const SKILL = '---\nname: a\ndescription: About a\nallowed-tools: Bash\n---\n\nBody\n';

describe('skill package', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'skill-package-'));
  });
  afterEach(() => rm(dir, { force: true, recursive: true }));

  it('gives the same archive for the same files, whatever order they were read in', () => {
    const files: [string, Uint8Array][] = [
      ['SKILL.md', bytes(SKILL)],
      ['a.txt', bytes('a')],
    ];
    const forward: SkillFiles = new Map(files);
    const backward: SkillFiles = new Map([...files].reverse());

    expect(zipSkill(forward).equals(zipSkill(backward))).toBe(true);
    expect(fingerprint(unzipSkill(zipSkill(forward)))).toBe(fingerprint(backward));
  });

  it('finds the skill inside the folder a published archive wraps it in', () => {
    const files = unzipSkill(
      zipSync({ 'README.md': bytes('repo'), 'pkg/SKILL.md': bytes(SKILL), 'pkg/x.md': bytes('x') }),
    );
    expect([...files.keys()].sort()).toEqual(['SKILL.md', 'x.md']);
  });

  it.each(['../evil.sh', 'a/../../evil.sh', '/etc/evil', String.raw`..\evil.sh`, 'C:/evil'])(
    'refuses an archive that would write to %s',
    (name) => {
      expect(() => unzipSkill(zipSync({ 'SKILL.md': bytes(SKILL), [name]: bytes('x') }))).toThrow(
        'unsafe path',
      );
    },
  );

  it('does not follow a link out of the folder, reading or writing', async () => {
    const skill = path.join(dir, 'skill');
    const outside = path.join(dir, 'outside');
    await mkdir(skill);
    await mkdir(outside);
    await writeFile(path.join(outside, 'id_rsa'), 'private');
    await writeFile(path.join(skill, 'SKILL.md'), SKILL);
    await symlink(outside, path.join(skill, 'docs'));

    const { files, outsideLinks } = await readSkillFolder(skill);
    expect([...files.keys()]).toEqual(['SKILL.md']);
    expect(outsideLinks).toEqual(['docs']);

    await expect(
      writeSkillFolder(skill, new Map([['docs/id_rsa', bytes('overwritten')]])),
    ).rejects.toThrow('outside');
    expect(await readFile(path.join(outside, 'id_rsa'), 'utf8')).toBe('private');
  });

  it('leaves the folder as it was when the new files cannot all be written', async () => {
    const skill = path.join(dir, 'skill');
    const outside = path.join(dir, 'outside');
    await mkdir(skill);
    await mkdir(outside);
    await writeFile(path.join(skill, 'old.sh'), 'old');
    await symlink(outside, path.join(skill, 'docs'));

    await expect(
      writeSkillFolder(
        skill,
        new Map([
          ['SKILL.md', bytes(SKILL)],
          ['docs/newdir/reference.md', bytes('x')],
        ]),
        ['old.sh'],
      ),
    ).rejects.toThrow('outside');

    expect((await readdir(skill)).sort()).toEqual(['docs', 'old.sh']);
    expect(await readdir(outside)).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual(['outside', 'skill']);
  });

  it('puts everything back when a file cannot take its place', async () => {
    const skill = path.join(dir, 'skill');
    await mkdir(path.join(skill, 'docs/node_modules'), { recursive: true });
    await mkdir(path.join(skill, 'scripts'));
    await writeFile(path.join(skill, 'docs/node_modules/dep.js'), 'dep');
    await writeFile(path.join(skill, 'SKILL.md'), 'v1');
    await writeFile(path.join(skill, 'scripts/old.sh'), 'old');

    await expect(
      writeSkillFolder(
        skill,
        new Map([
          ['SKILL.md', bytes('v2')],
          ['new/a.md', bytes('a')],
          ['docs', bytes('a file now')],
        ]),
        ['SKILL.md', 'scripts/old.sh'],
      ),
    ).rejects.toThrow('docs');

    expect(await readFile(path.join(skill, 'SKILL.md'), 'utf8')).toBe('v1');
    expect(await readFile(path.join(skill, 'scripts/old.sh'), 'utf8')).toBe('old');
    expect(await readFile(path.join(skill, 'docs/node_modules/dep.js'), 'utf8')).toBe('dep');
    expect((await readdir(skill)).sort()).toEqual(['SKILL.md', 'docs', 'scripts']);
    expect(await readdir(dir)).toEqual(['skill']);
  });

  it('lets a file replace a folder that holds nothing', async () => {
    const skill = path.join(dir, 'skill');
    await mkdir(path.join(skill, 'docs/empty'), { recursive: true });

    await writeSkillFolder(skill, new Map([['docs', bytes('a file now')]]));
    expect(await readFile(path.join(skill, 'docs'), 'utf8')).toBe('a file now');
  });

  it('replaces a file with a folder of the same name', async () => {
    const skill = path.join(dir, 'skill');
    await mkdir(skill);
    await writeFile(path.join(skill, 'docs'), 'one file');

    await writeSkillFolder(skill, new Map([['docs/a.md', bytes('a')]]), ['docs']);
    expect(await readFile(path.join(skill, 'docs/a.md'), 'utf8')).toBe('a');
  });

  describe('currentSkillMd', () => {
    const skill = { content: 'Body', description: 'About a', name: 'a' };

    it('keeps the author’s own file while the library agrees with it', () => {
      expect(text(currentSkillMd(skill, bytes(SKILL)))).toBe(SKILL);
    });

    it('writes an edit made in the app into it, keeping its other fields', () => {
      const edited = text(currentSkillMd({ ...skill, content: 'Edited' }, bytes(SKILL)));
      expect(readFrontMatter(edited)).toEqual({ description: 'About a', name: 'a' });
      expect(edited).toContain('allowed-tools: Bash');
      expect(edited).toContain('Edited');
      expect(edited).not.toContain('Body');
    });

    it('writes a front matter edit made in the app, and only that', () => {
      const archived = bytes(
        '---\nname: a\ndescription: About a\nallowed-tools: Bash\nlicense: MIT\ndate: 2026-01-02\nauthor:\n  name: Me\n  mail: me@x\n---\n\nBody\n',
      );
      const manifest = {
        'allowed-tools': 'Bash',
        'author': { name: 'Me' },
        'date': '2026-01-02T00:00:00.000Z',
        'description': 'About a',
        'license': 'MIT',
        'name': 'a',
        'repository': 'https://github.com/o/r',
        'sourceUrl': 'https://github.com/o/r/tree/main/a',
      };
      expect(currentSkillMd({ ...skill, manifest }, archived)).toBe(archived);

      const edited = text(
        currentSkillMd({ ...skill, manifest: { ...manifest, license: 'Apache-2.0' } }, archived),
      );
      expect(edited).toContain('license: Apache-2.0');
      expect(edited).toContain('allowed-tools: Bash');
      expect(edited).toContain('mail: me@x');
      expect(edited).not.toContain('github.com');
    });

    it('writes the file for a skill that was never packaged', () => {
      const manifest = { license: 'MIT', sourceUrl: 'https://example.com' };
      const written = text(currentSkillMd({ ...skill, description: 'Use: "x"', manifest }));
      expect(readFrontMatter(written)).toEqual({ description: 'Use: "x"', name: 'a' });
      expect(written).toContain('license: MIT');
      expect(written).not.toContain('sourceUrl');
    });
  });

  it('tells a real key from the way a guide writes about one', () => {
    const files: SkillFiles = new Map(
      Object.entries({
        '.env': 'A=1',
        '.env.example': 'API_KEY=',
        'guide.md':
          'Set `token = your-token` and use postgres://user:password@localhost or https://u:$PASS@host',
        'key.pem': '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----',
        'url.md': 'postgres://admin:hunter2x@db.example.com',
        'var.sh': 'curl -H "x: s3cr3t-value"',
      }).map(([name, content]) => [name, bytes(content)]),
    );
    expect(findCredentialFiles(files, { DEPLOY_TOKEN: 's3cr3t-value' })).toEqual([
      '.env',
      'key.pem',
      'url.md',
      'var.sh',
    ]);
  });
});
