import { describe, expect, it, vi } from 'vitest';

import type { ObjectPage, S3OrphanCleanupDeps, StoredObject } from './cleanup';
import { createUploadKeyMatcher, legacyKeySuffixes, runS3OrphanCleanup } from './cleanup';

const NOW = new Date('2026-12-12T00:00:00Z');
const DAYS_AGO = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

const uploadKey = (suffix: string) =>
  `files/494311/5d4fe402-080a-4885-bf54-eed290e1a2${suffix}.png`;

const object = (key: string, lastModified = DAYS_AGO(3), size = 10): StoredObject => ({
  key,
  lastModified,
  size,
});

const createDeps = (pages: ObjectPage[], referenced: string[] = []) => {
  const reported: string[] = [];
  const deps: S3OrphanCleanupDeps = {
    deleteObjects: vi.fn(async () => []),
    findReferencedKeys: vi.fn(
      async (keys: string[]) => new Set(keys.filter((key) => referenced.includes(key))),
    ),
    legacyReferences: new Set(),
    listObjects: vi.fn(async (_prefix: string, token?: string) => pages[Number(token ?? 0)]),
    report: (orphan) => reported.push(orphan.key),
  };
  return { deps, reported };
};

const run = (apply = false) => ({ apply, filePath: 'files', minAgeHours: 24, now: NOW });

describe('createUploadKeyMatcher', () => {
  const isUploadKey = createUploadKeyMatcher('files');

  it('matches the hour-bucket layout the upload flow writes', () => {
    expect(isUploadKey(uploadKey('1e'))).toBe(true);
  });

  it('skips objects other features keep under the same directory', () => {
    expect(isUploadKey('files/generations/2026-12-01/abc.png')).toBe(false);
    expect(isUploadKey('files/mcp/tool/2026-12-01/abc.png')).toBe(false);
    expect(isUploadKey('files/user_1/V1StGXR8_Z5jdHi6B-myT/report.pdf')).toBe(false);
    expect(isUploadKey(`images/494311/5d4fe402-080a-4885-bf54-eed290e1a21e.png`)).toBe(false);
  });
});

describe('legacyKeySuffixes', () => {
  it('collects every trailing path of a full URL', () => {
    const suffixes = legacyKeySuffixes([
      'https://s3.example.com/lobe/files/494311/a.png?X-Amz-Signature=1',
      'not a url',
    ]);

    expect(suffixes).toEqual(
      new Set(['lobe/files/494311/a.png', 'files/494311/a.png', '494311/a.png', 'a.png']),
    );
  });
});

describe('runS3OrphanCleanup', () => {
  it('reports unreferenced uploads without deleting them in a dry run', async () => {
    const { deps, reported } = createDeps(
      [{ objects: [object(uploadKey('1e'), DAYS_AGO(3), 7), object(uploadKey('2e'))] }],
      [uploadKey('2e')],
    );

    const summary = await runS3OrphanCleanup(deps, run());

    expect(reported).toEqual([uploadKey('1e')]);
    expect(deps.listObjects).toHaveBeenCalledWith('files/', undefined);
    expect(deps.deleteObjects).not.toHaveBeenCalled();
    expect(summary).toEqual({ deleted: 0, failed: [], orphanBytes: 7, orphans: 1, scanned: 2 });
  });

  it('deletes the orphans of every page with --apply and reports refused keys', async () => {
    const { deps } = createDeps([
      { continuationToken: '1', objects: [object(uploadKey('1e'))] },
      { objects: [object(uploadKey('2e')), object(uploadKey('3e'))] },
    ]);
    vi.mocked(deps.deleteObjects).mockImplementation(async (keys) =>
      keys.filter((key) => key === uploadKey('3e')),
    );

    const summary = await runS3OrphanCleanup(deps, run(true));

    expect(deps.listObjects).toHaveBeenNthCalledWith(2, 'files/', '1');
    expect(deps.deleteObjects).toHaveBeenNthCalledWith(1, [uploadKey('1e')]);
    expect(deps.deleteObjects).toHaveBeenNthCalledWith(2, [uploadKey('2e'), uploadKey('3e')]);
    expect(summary).toMatchObject({ deleted: 2, failed: [uploadKey('3e')], orphans: 3 });
  });

  it('never touches recent objects, other layouts or keys a legacy URL row still holds', async () => {
    const { deps, reported } = createDeps([
      {
        objects: [
          object(uploadKey('1e'), DAYS_AGO(0.5)),
          { key: uploadKey('2e'), size: 10 },
          object('files/generations/2026-12-01/abc.png'),
          object(uploadKey('3e')),
        ],
      },
    ]);
    deps.legacyReferences = legacyKeySuffixes([`https://cos.example.com/${uploadKey('3e')}`]);

    const summary = await runS3OrphanCleanup(deps, run(true));

    expect(reported).toEqual([]);
    expect(deps.findReferencedKeys).not.toHaveBeenCalled();
    expect(deps.deleteObjects).not.toHaveBeenCalled();
    expect(summary.scanned).toBe(4);
  });
});
