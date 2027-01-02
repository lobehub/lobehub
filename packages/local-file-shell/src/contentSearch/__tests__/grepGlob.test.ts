// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { toGrepIncludes } from '../grepIncludes';
import { LinuxContentSearchImpl } from '../impl/linux';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-glob-'));
  fs.mkdirSync(path.join(root, 'src/deep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'top.cpp'), 'needle\n');
  fs.writeFileSync(path.join(root, 'src/a.hpp'), 'needle\n');
  fs.writeFileSync(path.join(root, 'src/deep/b.cpp'), 'needle\n');
  fs.writeFileSync(path.join(root, 'src/c.txt'), 'needle\n');
});
afterEach(() => {
  fs.rmSync(root, { force: true, recursive: true });
});

const search = async (glob: string) => {
  const result = await new LinuxContentSearchImpl().grep({
    glob,
    pattern: 'needle',
    scope: root,
    tool: 'grep',
  });
  return result.matches
    .map((file) => path.relative(root, file as string).replaceAll('\\', '/'))
    .sort();
};

describe('globs on a machine that only has grep', () => {
  it.each([
    ['*.cpp', ['src/deep/b.cpp', 'top.cpp']],
    ['*.{cpp,hpp}', ['src/a.hpp', 'src/deep/b.cpp', 'top.cpp']],
    ['**/*.{cpp,hpp}', ['src/a.hpp', 'src/deep/b.cpp', 'top.cpp']],
    ['src/**/*.cpp', ['src/deep/b.cpp']],
  ])('finds the files of %s', async (glob, files) => {
    expect(await search(glob)).toEqual(files);
  });
});

describe('toGrepIncludes', () => {
  it.each([
    ['*.ts', ['*.ts']],
    ['**/*.ts', ['*.ts']],
    ['*.{ts,tsx}', ['*.ts', '*.tsx']],
    ['{a,b}.{c,d}', ['a.c', 'a.d', 'b.c', 'b.d']],
    ['*.{j,t}s{,x}', ['*.js', '*.jsx', '*.ts', '*.tsx']],
    ['{a,b{c,d}}', ['a', 'bc', 'bd']],
  ])('expands %s', (glob, includes) => {
    expect(toGrepIncludes(glob)).toEqual(includes);
  });

  it.each(['src/*.ts', 'src/**/*.ts', '!*.ts', '*.{ts', 'v{1..3}', '{a}'])(
    'leaves %s to another engine',
    (glob) => {
      expect(toGrepIncludes(glob)).toBeUndefined();
    },
  );
});
