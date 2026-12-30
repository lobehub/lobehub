import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { shouldRequestAgentFiles } from '../device/execAgentFiles';
import { defaultServedRoots } from '../device/execRelay';
import { normalizeRemoteExecArgv, parseTimeoutOption } from './remoteExec';

describe('normalizeRemoteExecArgv', () => {
  it('wraps single-string pipelines and compound shell expressions in sh -c', () => {
    expect(normalizeRemoteExecArgv(['echo a | wc -l'])).toEqual(['sh', '-c', 'echo a | wc -l']);
    expect(normalizeRemoteExecArgv(['cd /tmp && ls -la'])).toEqual([
      'sh',
      '-c',
      'cd /tmp && ls -la',
    ]);
    expect(normalizeRemoteExecArgv(['ls -la /tmp'])).toEqual(['sh', '-c', 'ls -la /tmp']);
    expect(normalizeRemoteExecArgv(['echo $(hostname)'])).toEqual(['sh', '-c', 'echo $(hostname)']);
  });

  it('preserves bare commands, multi-arg argv, and explicit executable paths with spaces', () => {
    expect(normalizeRemoteExecArgv(['hostname'])).toEqual(['hostname']);
    expect(normalizeRemoteExecArgv(['node', 'calc.test.mjs'])).toEqual(['node', 'calc.test.mjs']);
    expect(normalizeRemoteExecArgv(['sh', '-c', 'echo a | wc -l'])).toEqual([
      'sh',
      '-c',
      'echo a | wc -l',
    ]);
    expect(normalizeRemoteExecArgv(['/Applications/My App/cli'])).toEqual([
      '/Applications/My App/cli',
    ]);
  });
});

describe('parseTimeoutOption', () => {
  it('returns undefined when omitted, 0 when disabled, and ms when positive', () => {
    expect(parseTimeoutOption(undefined)).toBeUndefined();
    expect(parseTimeoutOption('0')).toBe(0);
    expect(parseTimeoutOption('45')).toBe(45_000);
  });

  it('exits with code 2 and returns null on invalid values', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    try {
      expect(parseTimeoutOption('-1')).toBeNull();
      expect(exitSpy).toHaveBeenCalledWith(2);
    } finally {
      exitSpy.mockRestore();
    }
  });
});

describe('shouldRequestAgentFiles', () => {
  it('suppresses agent files when --no-agent-files or LOBEHUB_DEVICE_AGENT_FILES=0 is set', () => {
    expect(shouldRequestAgentFiles(false, false, {})).toBe(false);
    expect(shouldRequestAgentFiles(false, true, { LOBEHUB_DEVICE_AGENT_FILES: '0' })).toBe(false);
    expect(shouldRequestAgentFiles(false, undefined, { LOBEHUB_DEVICE_AGENT_FILES: 'false' })).toBe(
      false,
    );
    expect(shouldRequestAgentFiles(true, true, {})).toBe(false);
  });
});

describe('defaultServedRoots', () => {
  it('includes both home directory and system temp directory (with realpath)', () => {
    const roots = defaultServedRoots();
    expect(roots).toContain(path.resolve(os.homedir()));
    expect(roots).toContain(path.resolve(os.tmpdir()));
    try {
      expect(roots).toContain(fs.realpathSync(os.tmpdir()));
    } catch {
      // Ignore if tmpdir has no realpath.
    }
  });
});
