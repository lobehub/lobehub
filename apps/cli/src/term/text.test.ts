import { describe, expect, it } from 'vitest';

import { joinCommandLine, keyToSequence, resolveShellLaunch, toPlainText } from './text';

describe('keyToSequence', () => {
  it('maps named keys case-insensitively', () => {
    expect(keyToSequence('Enter')).toBe('\r');
    expect(keyToSequence('up')).toBe('\u001B[A');
    expect(keyToSequence('PageDown')).toBe('\u001B[6~');
    expect(keyToSequence('F5')).toBe('\u001B[15~');
  });

  it('maps control and meta chords', () => {
    expect(keyToSequence('C-c')).toBe('\u0003');
    expect(keyToSequence('ctrl-D')).toBe('\u0004');
    expect(keyToSequence('C-]')).toBe('\u001D');
    expect(keyToSequence('M-x')).toBe('\u001Bx');
  });

  it('rejects an unknown key instead of typing it', () => {
    expect(() => keyToSequence('Entr')).toThrow(/Unknown key "Entr"/);
  });
});

describe('toPlainText', () => {
  it('drops escape sequences and normalizes line endings', () => {
    expect(toPlainText('\u001B[1;32mok\u001B[0m\r\nnext\u001B]0;title\u0007')).toBe('ok\nnext');
  });

  it('keeps only the last redraw of a carriage-return progress line', () => {
    expect(toPlainText('10%\r50%\r100%\ndone')).toBe('100%\ndone');
  });
});

describe('joinCommandLine', () => {
  it('takes a single argument as a whole command line', () => {
    expect(joinCommandLine(['npm run dev | tee log'], 'darwin')).toBe('npm run dev | tee log');
  });

  it('quotes several arguments for the target shell', () => {
    expect(joinCommandLine(['echo', "it's", 'a b'], 'linux')).toBe(`echo 'it'\\''s' 'a b'`);
    expect(joinCommandLine(['echo', "it's"], 'win32')).toBe(`echo 'it''s'`);
  });

  it('invokes a quoted Windows program with the call operator', () => {
    // PowerShell would print a bare quoted path instead of running it.
    expect(joinCommandLine(['C:\\Program Files\\nodejs\\node.exe', '-i'], 'win32')).toBe(
      `& 'C:\\Program Files\\nodejs\\node.exe' -i`,
    );
  });
});

describe('resolveShellLaunch', () => {
  it('runs a command through $SHELL -c, or an interactive shell', () => {
    expect(resolveShellLaunch('ls', { SHELL: '/bin/zsh' }, 'darwin')).toEqual({
      args: ['-c', 'ls'],
      file: '/bin/zsh',
    });
    expect(resolveShellLaunch(undefined, {}, 'linux')).toEqual({ args: ['-i'], file: '/bin/sh' });
  });

  it('uses PowerShell on Windows', () => {
    expect(resolveShellLaunch('dir', {}, 'win32')).toEqual({
      args: ['-NoLogo', '-NoProfile', '-Command', 'dir'],
      file: 'powershell.exe',
    });
  });
});
