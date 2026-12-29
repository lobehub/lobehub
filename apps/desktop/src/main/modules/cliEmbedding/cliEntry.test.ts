import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CLI_POINTER_ABI, resolveOtaCliScript, writeCliEntry } from './cliEntry';

let root: string;
let otaRoot: string;
let builtin: string;

const writeBundle = (file: string, source: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, source);
};

const point = (current: string | null, blacklist: string[] = []) =>
  writeFileSync(
    path.join(otaRoot, 'pointer.json'),
    JSON.stringify({ abi: CLI_POINTER_ABI, blacklist, current, previous: null }),
  );

const run = (...args: string[]) =>
  execFileSync(process.execPath, [path.join(otaRoot, 'entry.mjs'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, LOBEHUB_CLI_FORCE_BUILTIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const PRINT = (label: string) =>
  `console.log(${JSON.stringify(label)}, process.argv.slice(2).join(' '), process.env.LOBEHUB_CLI_EMBEDDED);`;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cli-entry-'));
  otaRoot = path.join(root, 'ota', 'cli');
  builtin = path.join(root, 'builtin', 'dist', 'index.js');
  writeBundle(builtin, PRINT('builtin'));
  writeCliEntry(otaRoot, builtin);
});

afterEach(() => rmSync(root, { force: true, recursive: true }));

describe('generated CLI entry', () => {
  it('runs the bundled CLI without a pointer', () => {
    expect(run('status', '--json')).toBe('builtin status --json 1');
    expect(resolveOtaCliScript(otaRoot)).toBeNull();
  });

  it('runs the version the pointer selects', () => {
    const script = path.join(otaRoot, 'versions', '1.1.0', 'dist', 'index.js');
    writeBundle(script, PRINT('ota'));
    point('1.1.0');
    expect(run('a')).toBe('ota a 1');
    expect(resolveOtaCliScript(otaRoot)).toBe(script);
  });

  it('ignores a blacklisted, missing or unsafe version', () => {
    writeBundle(path.join(otaRoot, 'versions', '1.1.0', 'dist', 'index.js'), PRINT('ota'));
    point('1.1.0', ['1.1.0']);
    expect(run()).toBe('builtin  1');
    point('1.2.0');
    expect(run()).toBe('builtin  1');
    point('../../builtin');
    expect(run()).toBe('builtin  1');
  });

  it('falls back to the bundled CLI and reports a bundle that fails to load', () => {
    writeBundle(path.join(otaRoot, 'versions', '1.1.0', 'dist', 'index.js'), 'export const = ;');
    point('1.1.0');
    expect(run('x')).toBe('builtin x 1');
    expect(existsSync(path.join(otaRoot, 'failed', '1.1.0'))).toBe(true);
    expect(readFileSync(path.join(otaRoot, 'failed', '1.1.0'), 'utf8')).toContain('SyntaxError');
  });
});
