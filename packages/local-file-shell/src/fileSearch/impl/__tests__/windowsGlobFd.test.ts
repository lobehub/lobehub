import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const execaMock = vi.hoisted(() => vi.fn());
vi.mock('execa', () => ({ execa: execaMock }));

vi.mock('../../../logger', () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const { WindowsSearchServiceImpl } = await import('../windows');

/**
 * `globWithFd` parsed `fd` output with `.split('\r\n')`. `fd` is a Rust binary and writes
 * `\n` on every platform, including Windows, so a listing of N files became one
 * concatenated path. `getFilesWithStats` then failed `stat()` on it, fell back to
 * `mtime: 0`, and the caller received a single path that does not exist — a silent
 * "found one file" answer for a directory with many.
 *
 * The sibling `searchWithFd` always split on `\n`, which is why search worked while glob
 * did not on the same machine.
 *
 * The scope must exist on disk because `glob()` short-circuits on a missing scope before
 * it ever reaches the fd branch, so these use a real temp directory and pair the mocked
 * `fd` listing with the real files.
 */
const scope = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-fd-glob-'));
const files = ['alpha.txt', 'beta.txt', 'gamma.md'].map((n) => path.join(scope, n));
for (const f of files) fs.writeFileSync(f, 'x');

/** fd echoes the paths it would really emit, joined with LF. */
const lfListing = () => files.join('\n') + '\n';
const crlfListing = () => files.join('\r\n') + '\r\n';

const useFd = (stdout: string) => {
  execaMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'where') return { exitCode: 0, stderr: '', stdout: 'C:\\bin\\fd.exe' };
    if (cmd === 'fd') return { exitCode: 0, stderr: '', stdout };
    return { exitCode: 0, stderr: '', stdout: '' };
  });
};

describe('WindowsSearchServiceImpl glob parsing of fd output', () => {
  beforeEach(() => {
    execaMock.mockReset();
  });

  it('splits an LF-only fd listing into one path per file', async () => {
    useFd(lfListing());

    const result = await new WindowsSearchServiceImpl().glob({ pattern: '*.txt', scope });

    expect(result.engine).toBe('fd');
    expect(result.total_files).toBe(3);
    expect([...result.files].sort()).toEqual([...files].sort());
  });

  it('does not collapse the listing into one concatenated path', async () => {
    useFd(lfListing());

    const result = await new WindowsSearchServiceImpl().glob({ pattern: '*.txt', scope });

    expect(result.files).not.toHaveLength(1);
    expect(result.files.every((f) => fs.existsSync(f))).toBe(true);
  });

  it('still accepts a CRLF listing', async () => {
    useFd(crlfListing());

    const result = await new WindowsSearchServiceImpl().glob({ pattern: '*.txt', scope });

    expect(result.total_files).toBe(3);
  });

  it('honours limit against the split entries, not the raw blob', async () => {
    useFd(lfListing());

    const result = await new WindowsSearchServiceImpl().glob({
      limit: 2,
      pattern: '*.txt',
      scope,
    });

    expect(result.total_files).toBe(2);
    expect(result.files.every((f) => fs.existsSync(f))).toBe(true);
  });
});
