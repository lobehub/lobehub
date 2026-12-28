import { zipSync } from 'fflate';
import { sha256 } from 'js-sha256';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPackageReader, MAX_FILES_READ_ONE_BY_ONE } from './packageReader';

const encode = (text: string) => new TextEncoder().encode(text);

/** A package of `count` notes, with its objects in storage by hash. */
const createPackage = (count: number, options: { folder?: string } = {}) => {
  const files = Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`notes/${i}.md`, encode(`# Note ${i}`)]),
  );
  const zip = zipSync({
    ...Object.fromEntries(
      Object.entries(files).map(([path, data]) => [`${options.folder ?? ''}${path}`, data]),
    ),
    [`${options.folder ?? ''}SKILL.md`]: encode('---\nname: notes\n---'),
  });
  const objects = new Map([
    ...Object.values(files).map((data) => [sha256(data), data] as const),
    ['zip-hash', zip] as const,
  ]);
  const readByHash = vi.fn(async (hash: string) => {
    const bytes = objects.get(hash);
    if (!bytes) throw new Error(`missing ${hash}`);
    return bytes;
  });
  const resources = Object.fromEntries(
    Object.entries(files).map(([path, data]) => [
      path,
      { fileHash: sha256(data), size: data.length },
    ]),
  );
  return { files, objects, readByHash, resources };
};

/** Reads every file of the package as text, by path. */
const readAll = async ({ readByHash, resources }: ReturnType<typeof createPackage>) => {
  const read = await createPackageReader({
    files: Object.values(resources),
    readByHash,
    zipFileHash: 'zip-hash',
  });
  return Object.fromEntries(
    await Promise.all(
      Object.entries(resources).map(
        async ([path, meta]) => [path, Buffer.from(await read(meta)).toString()] as const,
      ),
    ),
  );
};

const textOf = (files: Record<string, Uint8Array>) =>
  Object.fromEntries(
    Object.entries(files).map(([path, data]) => [path, Buffer.from(data).toString()]),
  );

describe('createPackageReader', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads up to 25 files one by one', async () => {
    const pkg = createPackage(MAX_FILES_READ_ONE_BY_ONE);
    const { files, readByHash } = pkg;

    const result = await readAll(pkg);

    expect(result).toEqual(textOf(files));
    expect(readByHash).toHaveBeenCalledTimes(25);
    expect(readByHash).not.toHaveBeenCalledWith('zip-hash');
  });

  it.each([undefined, 'notes-skill/'])(
    'reads more than 25 files out of the zip in one read (folder: %s)',
    async (folder) => {
      const pkg = createPackage(26, { folder });
      const { files, readByHash } = pkg;

      const result = await readAll(pkg);

      expect(result).toEqual(textOf(files));
      expect(readByHash).toHaveBeenCalledExactlyOnceWith('zip-hash');
    },
  );

  it('reads one by one what the zip does not hold as recorded', async () => {
    const pkg = createPackage(30);
    const { objects, readByHash, resources } = pkg;
    // Same size as the entry in the zip, other content.
    const other = encode('# Note X');
    objects.set(sha256(other), other);
    resources['notes/3.md'] = { fileHash: sha256(other), size: other.length };

    const result = await readAll(pkg);

    expect(result['notes/3.md']).toBe('# Note X');
    expect(readByHash.mock.calls.map(([hash]) => hash)).toEqual(['zip-hash', sha256(other)]);
  });

  it.each([
    ['is missing', undefined],
    ['is damaged', encode('not a zip')],
  ])('reads one by one when the zip %s', async (_, zip) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pkg = createPackage(30);
    const { files, objects } = pkg;
    if (zip) objects.set('zip-hash', zip);
    else objects.delete('zip-hash');

    const result = await readAll(pkg);

    expect(result).toEqual(textOf(files));
    expect(log).toHaveBeenCalledOnce();
  });

  it('batches hash-to-URL lookup in one query when reading blobs without a zip', async () => {
    const pkg = createPackage(10);
    const { files, objects, readByHash, resources } = pkg;
    const findUrlsByHashes = vi.fn(
      async (hashes: string[]) => new Map(hashes.map((hash) => [hash, `blobs/${hash}`])),
    );
    const readByUrl = vi.fn(async (url: string) => {
      const hash = url.slice('blobs/'.length);
      return objects.get(hash)!;
    });

    const read = await createPackageReader({
      files: Object.values(resources),
      findUrlsByHashes,
      readByHash,
      readByUrl,
      zipFileHash: null,
    });
    const result = Object.fromEntries(
      await Promise.all(
        Object.entries(resources).map(
          async ([path, meta]) => [path, Buffer.from(await read(meta)).toString()] as const,
        ),
      ),
    );

    expect(result).toEqual(textOf(files));
    expect(findUrlsByHashes).toHaveBeenCalledTimes(1);
    expect(readByUrl).toHaveBeenCalledTimes(10);
    expect(readByHash).not.toHaveBeenCalled();
  });
});
