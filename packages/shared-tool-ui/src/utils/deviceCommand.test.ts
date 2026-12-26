import { describe, expect, it } from 'vitest';

import {
  getDeviceCommand,
  parseDeviceEditDiff,
  parseDeviceReadOutput,
  stripRemotePrefix,
} from './deviceCommand';

describe('getDeviceCommand', () => {
  it('parses lh device exec with explicit device id and strips boilerplate', () => {
    expect(
      getDeviceCommand('lh device exec 6a44284baf6d0fb1bb10c4ecac239879 -- git status --short'),
    ).toEqual({
      command: 'git status --short',
      deviceId: '6a44284baf6d0fb1bb10c4ecac239879',
      kind: 'exec',
    });
  });

  it('parses lh device exec without device id and with --cwd / -w / env options', () => {
    expect(
      getDeviceCommand(
        'lh device exec --cwd ~/app/lobehub -w ws_1 -e NODE_ENV=test -- pnpm test src/foo.test.ts',
      ),
    ).toEqual({
      command: 'pnpm test src/foo.test.ts',
      cwd: '~/app/lobehub',
      kind: 'exec',
    });
  });

  it('unwraps login-shell wrappers from Codex and handles compound prefixes', () => {
    expect(getDeviceCommand(`/bin/zsh -lc 'cd /tmp && lh device exec -- git diff HEAD~1'`)).toEqual(
      {
        command: 'git diff HEAD~1',
        kind: 'exec',
      },
    );

    expect(
      getDeviceCommand('LOBEHUB_CLI=/usr/local/bin/lh "$LOBEHUB_CLI" device exec -- ls -la'),
    ).toEqual({
      command: 'ls -la',
      kind: 'exec',
    });
  });

  it('does not flash raw hex device ids while streaming lh device exec', () => {
    expect(getDeviceCommand('lh device exec 6a44284baf6d0fb1bb10c4ecac239879')).toEqual({
      command: '',
      deviceId: '6a44284baf6d0fb1bb10c4ecac239879',
      kind: 'exec',
    });
  });

  it('parses lh device read with single or multiple paths and line range options', () => {
    expect(
      getDeviceCommand(
        'lh device read src/app.ts src/utils.ts --offset 20 --limit 100 --cwd ~/repo',
      ),
    ).toEqual({
      cwd: '~/repo',
      kind: 'read',
      limit: 100,
      offset: 20,
      paths: ['src/app.ts', 'src/utils.ts'],
    });
  });

  it('parses lh device edit with inline flags or piped heredoc JSON', () => {
    expect(
      getDeviceCommand(
        `lh device edit src/index.ts --old 'const a = 1;' --new 'const a = 2;' --dry-run`,
      ),
    ).toEqual({
      dryRun: true,
      kind: 'edit',
      newString: 'const a = 2;',
      oldString: 'const a = 1;',
      path: 'src/index.ts',
    });

    expect(
      getDeviceCommand(`cat <<'EOF' | lh device edit src/index.ts\n{"old":"a","new":"b"}\nEOF`),
    ).toEqual({
      kind: 'edit',
      path: 'src/index.ts',
    });
  });

  it('parses lh device write, cp, and use', () => {
    expect(getDeviceCommand(`lh device write notes/todo.md --append --content 'hello'`)).toEqual({
      append: true,
      content: 'hello',
      kind: 'write',
      path: 'notes/todo.md',
    });

    expect(getDeviceCommand('lh device cp remote:screenshots/app.png ./app.png')).toEqual({
      dst: './app.png',
      kind: 'cp',
      src: 'remote:screenshots/app.png',
    });

    expect(getDeviceCommand('lh device use dev-mac --cwd ~/work/app')).toEqual({
      cwd: '~/work/app',
      deviceId: 'dev-mac',
      kind: 'use',
    });
  });

  it('ignores non-command occurrences inside quoted arguments or unrelated commands', () => {
    expect(getDeviceCommand(`echo "lh device exec -- rm -rf /"`)).toBeUndefined();
    expect(getDeviceCommand(`printf 'x; lh device read a.ts'`)).toBeUndefined();
    expect(getDeviceCommand('git status')).toBeUndefined();
    expect(getDeviceCommand('lh goal create "Ship it"')).toBeUndefined();
    expect(getDeviceCommand('lh device list')).toBeUndefined();
  });
});

describe('parseDeviceEditDiff', () => {
  it('reconstructs old/new content and line stats from plain unified diff output', () => {
    const diff = [
      '--- a/src/foo.ts',
      '+++ b/src/foo.ts',
      '@@ -1,4 +1,5 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 20;',
      '+const c = 30;',
      ' export { a, b };',
    ].join('\n');

    expect(parseDeviceEditDiff(diff)).toEqual({
      filePath: 'src/foo.ts',
      linesAdded: 2,
      linesDeleted: 1,
      newContent: 'const a = 1;\nconst b = 20;\nconst c = 30;\nexport { a, b };',
      oldContent: 'const a = 1;\nconst b = 2;\nexport { a, b };',
    });
  });

  it('parses --json edit output', () => {
    const json = JSON.stringify({
      diff: '--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n',
      dryRun: false,
      path: 'a.ts',
      replacements: 1,
    });

    expect(parseDeviceEditDiff(json)).toEqual({
      filePath: 'a.ts',
      linesAdded: 1,
      linesDeleted: 1,
      newContent: 'new',
      oldContent: 'old',
    });
  });

  it('falls back to inline old/new args when output has no diff yet', () => {
    expect(
      parseDeviceEditDiff('', {
        filePath: 'src/a.ts',
        newString: 'line1\nline2',
        oldString: 'line0',
      }),
    ).toEqual({
      filePath: 'src/a.ts',
      linesAdded: 2,
      linesDeleted: 1,
      newContent: 'line1\nline2',
      oldContent: 'line0',
    });
  });
});

describe('parseDeviceReadOutput', () => {
  it('strips numbered gutters and preserves truncation footer', () => {
    const raw = [
      '   1| import fs from "node:fs";',
      '   2| ',
      '   3| console.log(fs);',
      '... showing lines 1-3 of 120 (pass --offset 4 for more)',
    ].join('\n');

    expect(parseDeviceReadOutput(raw)).toEqual({
      content: 'import fs from "node:fs";\n\nconsole.log(fs);',
      truncatedNote: '... showing lines 1-3 of 120 (pass --offset 4 for more)',
    });
  });

  it('parses --json single-file read output', () => {
    const raw = JSON.stringify({
      content: '   1| export const x = 1;\n',
      endLine: 1,
      kind: 'text',
      path: 'src/x.ts',
      startLine: 1,
      totalLines: 1,
      truncated: false,
    });

    expect(parseDeviceReadOutput(raw)).toEqual({
      content: 'export const x = 1;',
      filePath: 'src/x.ts',
      truncatedNote: undefined,
    });
  });

  it('returns undefined for multi-file banners so raw view handles them', () => {
    expect(parseDeviceReadOutput('==> a.ts <==\n   1| a\n==> b.ts <==\n   1| b\n')).toBeUndefined();
  });
});

describe('stripRemotePrefix', () => {
  it('strips remote: prefix only at the start', () => {
    expect(stripRemotePrefix('remote:src/a.ts')).toBe('src/a.ts');
    expect(stripRemotePrefix('./local.ts')).toBe('./local.ts');
  });
});
