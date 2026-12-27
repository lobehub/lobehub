import { zipSync } from 'fflate';
import { sha256 } from 'js-sha256';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_FILES_READ_ONE_BY_ONE, readPackageFiles } from './readPackageFiles';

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

const byPath = (result: { data: Uint8Array; path: string }[]) =>
  Object.fromEntries(result.map(({ data, path }) => [path, Buffer.from(data).toString()]));

const textOf = (files: Record<string, Uint8Array>) =>
  Object.fromEntries(
    Object.entries(files).map(([path, data]) => [path, Buffer.from(data).toString()]),
  );

describe('readPackageFiles', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads up to 25 files one by one', async () => {
    const { files, readByHash, resources } = createPackage(MAX_FILES_READ_ONE_BY_ONE);

    const result = await readPackageFiles({ readByHash, resources, zipFileHash: 'zip-hash' });

    expect(byPath(result)).toEqual(textOf(files));
    expect(readByHash).toHaveBeenCalledTimes(25);
    expect(readByHash).not.toHaveBeenCalledWith('zip-hash');
  });

  it.each([undefined, 'notes-skill/'])(
    'reads more than 25 files out of the zip in one read (folder: %s)',
    async (folder) => {
      const { files, readByHash, resources } = createPackage(26, { folder });

      const result = await readPackageFiles({ readByHash, resources, zipFileHash: 'zip-hash' });

      expect(byPath(result)).toEqual(textOf(files));
      expect(readByHash).toHaveBeenCalledExactlyOnceWith('zip-hash');
    },
  );

  it('reads one by one what the zip does not hold as recorded', async () => {
    const { objects, readByHash, resources } = createPackage(30);
    // Same size as the entry in the zip, other content.
    const other = encode('# Note X');
    objects.set(sha256(other), other);
    resources['notes/3.md'] = { fileHash: sha256(other), size: other.length };

    const result = await readPackageFiles({ readByHash, resources, zipFileHash: 'zip-hash' });

    expect(byPath(result)['notes/3.md']).toBe('# Note X');
    expect(readByHash.mock.calls.map(([hash]) => hash)).toEqual(['zip-hash', sha256(other)]);
  });

  it.each([
    ['is missing', undefined],
    ['is damaged', encode('not a zip')],
  ])('reads one by one when the zip %s', async (_, zip) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { files, objects, readByHash, resources } = createPackage(30);
    if (zip) objects.set('zip-hash', zip);
    else objects.delete('zip-hash');

    const result = await readPackageFiles({ readByHash, resources, zipFileHash: 'zip-hash' });

    expect(byPath(result)).toEqual(textOf(files));
    expect(log).toHaveBeenCalledOnce();
  });
});
