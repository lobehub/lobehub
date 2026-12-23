import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve(import.meta.dirname, 'should-build.mjs');

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'workbench-should-build-'));
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

const detect = (files: string[], manifest?: string[]) => {
  const output = path.join(dir, 'output');
  writeFileSync(output, '');
  const manifestPath = path.join(dir, 'build-inputs.txt');
  if (manifest) writeFileSync(manifestPath, `${manifest.join('\n')}\n`);

  execFileSync('node', [script, '--files', ...files], {
    env: {
      ...process.env,
      GITHUB_OUTPUT: output,
      WORKBENCH_MANIFEST: manifest ? manifestPath : path.join(dir, 'missing.txt'),
    },
    stdio: 'pipe',
  });

  return Object.fromEntries(
    readFileSync(output, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  );
};

const manifest = ['src/services/verify.ts', 'packages/locales/src/default/verify.ts'];

describe('workbench should-build', () => {
  it('builds without a preview when only a shared input changed', () => {
    expect(detect(['src/services/verify.ts'], manifest)).toEqual({
      should_build: 'true',
      should_preview: 'false',
    });
  });

  it('builds with a preview when the app itself changed', () => {
    expect(detect(['apps/workbench/app/root.tsx', 'README.md'], manifest)).toEqual({
      should_build: 'true',
      should_preview: 'true',
    });
  });

  it('skips a default locale namespace the workbench loaders do not bundle', () => {
    expect(detect(['packages/locales/src/default/setting.ts'], manifest)).toEqual({
      should_build: 'false',
      should_preview: 'false',
    });
  });

  it('still builds for a bundled default locale namespace', () => {
    expect(detect(['packages/locales/src/default/verify.ts'], manifest)).toEqual({
      should_build: 'true',
      should_preview: 'false',
    });
  });

  it('builds without a manifest and decides the preview from the paths', () => {
    expect(detect(['src/features/Conversation/index.ts'])).toEqual({
      should_build: 'true',
      should_preview: 'false',
    });
  });
});
