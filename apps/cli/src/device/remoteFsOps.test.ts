import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ClientSession, RemoteFs } from 'boxide';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildUnifiedDiff,
  copyRemoteFile,
  editRemoteFile,
  formatTextLines,
  type OpenRemoteFsFn,
  parseCopySpec,
  readRemoteFiles,
  resolveRemoteFsTarget,
  writeRemoteFile,
} from './remoteFsOps';

const dummyClient = {} as ClientSession;

interface FakeFsState {
  dirs: Set<string>;
  files: Map<string, Uint8Array>;
}

const createFakeOpenFs = (
  state: FakeFsState,
  homeRoot = '/Users/alice',
): { mountedRoots: string[]; openFs: OpenRemoteFsFn } => {
  const mountedRoots: string[] = [];
  const openFs: OpenRemoteFsFn = async (_client, root) => {
    const actualRoot = root || homeRoot;
    if (!actualRoot.startsWith(homeRoot)) {
      throw new Error(`${actualRoot} is not a served root`);
    }
    if (!state.dirs.has(actualRoot)) {
      throw new Error(`${actualRoot} does not exist`);
    }
    mountedRoots.push(actualRoot);

    const fullPath = (rel: string) => (rel ? path.posix.join(actualRoot, rel) : actualRoot);

    const fs: Partial<RemoteFs> = {
      close: vi.fn(),
      exists: async (rel: string) =>
        state.files.has(fullPath(rel)) || state.dirs.has(fullPath(rel)),
      mkdir: async (rel: string) => {
        const target = fullPath(rel);
        let cur = homeRoot;
        state.dirs.add(cur);
        const tail = path.posix.relative(homeRoot, target);
        for (const seg of tail.split('/').filter(Boolean)) {
          cur = path.posix.join(cur, seg);
          state.dirs.add(cur);
        }
      },
      readFile: (async (rel: string, opts?: { encoding?: BufferEncoding }) => {
        const key = fullPath(rel);
        if (state.dirs.has(key))
          throw new Error(`EISDIR: illegal operation on a directory: ${key}`);
        const data = state.files.get(key);
        if (!data) throw new Error(`ENOENT: ${key}`);
        if (opts?.encoding) return Buffer.from(data).toString(opts.encoding);
        return data;
      }) as RemoteFs['readFile'],
      readdir: (async (rel: string) => {
        const dirPath = fullPath(rel);
        if (!state.dirs.has(dirPath)) throw new Error(`ENOENT: ${dirPath}`);
        const prefix = `${dirPath}/`;
        const names = new Map<string, 'dir' | 'file'>();
        for (const d of state.dirs) {
          if (!d.startsWith(prefix)) continue;
          const tail = d.slice(prefix.length);
          if (tail && !tail.includes('/')) names.set(tail, 'dir');
        }
        for (const f of state.files.keys()) {
          if (!f.startsWith(prefix)) continue;
          const tail = f.slice(prefix.length);
          if (tail && !tail.includes('/')) names.set(tail, 'file');
        }
        return [...names.entries()].map(([name, kind]) => ({
          isDirectory: () => kind === 'dir',
          isFile: () => kind === 'file',
          isSymbolicLink: () => false,
          name,
        }));
      }) as RemoteFs['readdir'],
      writeFile: async (rel: string, data: Uint8Array | string) => {
        const key = fullPath(rel);
        state.files.set(
          key,
          typeof data === 'string' ? Buffer.from(data, 'utf8') : new Uint8Array(data),
        );
      },
    };
    return fs as RemoteFs;
  };
  return { mountedRoots, openFs };
};

describe('resolveRemoteFsTarget', () => {
  it('resolves ~/ paths against empty mountRoot (remote $HOME)', () => {
    expect(resolveRemoteFsTarget('~/repo/src/app.ts')).toEqual({
      displayPath: '~/repo/src/app.ts',
      mountRoot: '',
      relPath: 'repo/src/app.ts',
    });
  });

  it('resolves relative paths against defaultCwd', () => {
    expect(resolveRemoteFsTarget('src/app.ts', '/Users/alice/repo')).toEqual({
      displayPath: '/Users/alice/repo/src/app.ts',
      mountRoot: '/Users/alice/repo/src',
      relPath: 'app.ts',
    });
  });

  it('resolves absolute POSIX and Windows paths', () => {
    expect(resolveRemoteFsTarget('/Users/alice/repo/README.md')).toEqual({
      displayPath: '/Users/alice/repo/README.md',
      mountRoot: '/Users/alice/repo',
      relPath: 'README.md',
    });
    expect(resolveRemoteFsTarget('C:\\Users\\alice\\app\\index.ts')).toEqual({
      displayPath: 'C:\\Users\\alice\\app\\index.ts',
      mountRoot: 'C:\\Users\\alice\\app',
      relPath: 'index.ts',
    });
  });

  it('rejects relative paths that escape home when no cwd is set', () => {
    expect(() => resolveRemoteFsTarget('../etc/passwd')).toThrow(/escapes/);
  });
});

describe('formatTextLines & buildUnifiedDiff', () => {
  it('formats numbered slices with offset, limit, and truncation metadata', () => {
    const slice = formatTextLines('a\nb\nc\nd\n', { limit: 2, offset: 2 });
    expect(slice).toEqual({
      content: '   2| b\n   3| c\n',
      endLine: 3,
      startLine: 2,
      totalLines: 4,
      truncated: true,
    });
  });

  it('produces a clean unified diff with context lines', () => {
    const before = 'line1\nline2\nconst a = 1;\nline4\n';
    const after = 'line1\nline2\nconst a = 2;\nline4\n';
    const diff = buildUnifiedDiff('src/a.ts', before, after);
    expect(diff).toContain('--- a/src/a.ts');
    expect(diff).toContain('+++ b/src/a.ts');
    expect(diff).toContain('-const a = 1;');
    expect(diff).toContain('+const a = 2;');
  });
});

describe('remoteFsOps end-to-end with mocked RemoteFs', () => {
  let tmpDir: string;
  let state: FakeFsState;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'lh-remote-fs-ops-'));
    state = {
      dirs: new Set(['/Users/alice', '/Users/alice/repo', '/Users/alice/repo/src']),
      files: new Map([
        ['/Users/alice/repo/src/a.ts', Buffer.from('export const x = 1;\nexport const y = 2;\n')],
        ['/Users/alice/repo/src/b.ts', Buffer.from('console.log("hi");\n')],
        ['/Users/alice/repo/shot.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])],
        ['/Users/alice/repo/bin.dat', new Uint8Array([0x00, 0x01, 0x02, 0x03])],
      ]),
    };
  });

  afterEach(() => {
    rmSync(tmpDir, { force: true, recursive: true });
  });

  it('batch-reads text files, fetches images to a local temp path, flags binaries, and isolates errors', async () => {
    const { openFs } = createFakeOpenFs(state);
    const results = await readRemoteFiles(
      dummyClient,
      ['src/a.ts', 'shot.png', 'bin.dat', 'missing.ts'],
      {
        cwd: '/Users/alice/repo',
        deviceId: 'dev_mac_1',
        imageDir: tmpDir,
        openFs,
      },
    );

    expect(results[0]).toMatchObject({
      content: '   1| export const x = 1;\n   2| export const y = 2;\n',
      kind: 'text',
      totalLines: 2,
      truncated: false,
    });
    expect(results[1]).toMatchObject({ bytes: 6, kind: 'image' });
    expect(readFileSync(results[1]!.localImagePath!)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
    );
    expect(results[2]).toMatchObject({ kind: 'binary' });
    expect(results[3]).toMatchObject({ kind: 'error' });
  });

  it('lists directories (including served root) and fetches PDFs over legacy RemoteFs fallback', async () => {
    const pdfBytes = Buffer.from('%PDF-1.7\nhello\n%%EOF\n');
    state.files.set('/Users/alice/repo/spec.pdf', pdfBytes);
    const { openFs } = createFakeOpenFs(state);

    const [subDir, rootDir, pdf] = await readRemoteFiles(
      dummyClient,
      ['src', '/Users/alice', 'spec.pdf'],
      {
        cwd: '/Users/alice/repo',
        deviceId: 'dev_mac_1',
        fileDir: tmpDir,
        openFs,
      },
    );

    expect(subDir).toMatchObject({ kind: 'directory', totalEntries: 2, truncated: false });
    expect(subDir?.content).toBe('a.ts\nb.ts\n');

    expect(rootDir).toMatchObject({ kind: 'directory', totalEntries: 1, truncated: false });
    expect(rootDir?.content).toBe('repo/\n');

    expect(pdf).toMatchObject({ bytes: pdfBytes.byteLength, kind: 'document' });
    expect(readFileSync(pdf!.localFilePath!)).toEqual(pdfBytes);
  });

  it('edits uniquely, emits a unified diff, and rejects ambiguous matches without --all', async () => {
    const { openFs } = createFakeOpenFs(state);
    const edited = await editRemoteFile(dummyClient, 'src/a.ts', {
      cwd: '/Users/alice/repo',
      newString: 'export const x = 42;',
      oldString: 'export const x = 1;',
      openFs,
    });
    expect(edited.replacements).toBe(1);
    expect(edited.diff).toContain('-export const x = 1;');
    expect(edited.diff).toContain('+export const x = 42;');
    expect(Buffer.from(state.files.get('/Users/alice/repo/src/a.ts')!).toString('utf8')).toBe(
      'export const x = 42;\nexport const y = 2;\n',
    );

    // Ambiguous match fails clearly unless replaceAll is set.
    await expect(
      editRemoteFile(dummyClient, 'src/a.ts', {
        cwd: '/Users/alice/repo',
        newString: 'let',
        oldString: 'const',
        openFs,
      }),
    ).rejects.toThrow(/Found 2 matches.*lines 1, 2/);

    const replacedAll = await editRemoteFile(dummyClient, 'src/a.ts', {
      cwd: '/Users/alice/repo',
      newString: 'let',
      oldString: 'const',
      openFs,
      replaceAll: true,
    });
    expect(replacedAll.replacements).toBe(2);
    expect(Buffer.from(state.files.get('/Users/alice/repo/src/a.ts')!).toString('utf8')).toBe(
      'export let x = 42;\nexport let y = 2;\n',
    );
  });

  it('writes files creating missing nested parent directories and supports append', async () => {
    const { openFs } = createFakeOpenFs(state);
    const created = await writeRemoteFile(dummyClient, 'nested/deep/new.txt', {
      content: 'hello\n',
      cwd: '/Users/alice/repo',
      openFs,
    });
    expect(created).toMatchObject({ appended: false, bytes: 6, created: true, lines: 1 });
    expect(
      Buffer.from(state.files.get('/Users/alice/repo/nested/deep/new.txt')!).toString('utf8'),
    ).toBe('hello\n');

    const appended = await writeRemoteFile(dummyClient, 'nested/deep/new.txt', {
      append: true,
      content: 'world\n',
      cwd: '/Users/alice/repo',
      openFs,
    });
    expect(appended).toMatchObject({ appended: true, bytes: 12, created: false });
    expect(
      Buffer.from(state.files.get('/Users/alice/repo/nested/deep/new.txt')!).toString('utf8'),
    ).toBe('hello\nworld\n');
  });

  it('copies files in both directions with remote: prefix', async () => {
    const { openFs } = createFakeOpenFs(state);
    const localOut = path.join(tmpDir, 'downloaded.png');
    const dl = await copyRemoteFile(dummyClient, 'remote:shot.png', localOut, {
      cwd: '/Users/alice/repo',
      openFs,
    });
    expect(dl.direction).toBe('download');
    expect(readFileSync(localOut)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));

    const localIn = path.join(tmpDir, 'upload.txt');
    writeFileSync(localIn, 'uploaded payload');
    const ul = await copyRemoteFile(dummyClient, localIn, 'remote:uploads/payload.txt', {
      cwd: '/Users/alice/repo',
      openFs,
    });
    expect(ul.direction).toBe('upload');
    expect(
      Buffer.from(state.files.get('/Users/alice/repo/uploads/payload.txt')!).toString('utf8'),
    ).toBe('uploaded payload');
  });

  it('rejects paths outside $HOME with an actionable message and rejects invalid cp specs', async () => {
    const { openFs } = createFakeOpenFs(state);
    const results = await readRemoteFiles(dummyClient, ['/etc/hosts'], {
      deviceId: 'dev_mac_1',
      openFs,
    });
    expect(results[0]).toMatchObject({
      error: expect.stringContaining('outside the remote device'),
      kind: 'error',
    });
    expect(() => parseCopySpec('a.txt', 'b.txt')).toThrow(/remote:/);
    expect(() => parseCopySpec('remote:a.txt', 'remote:b.txt')).toThrow(/remote:/);
  });
});
