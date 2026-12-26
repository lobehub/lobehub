import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, rm } from 'node:fs/promises';
import path from 'node:path';

const MAX_NAME_BYTES = 240;
const MAX_ATTEMPTS = 1000;

export const safeFileName = (name: string): string => {
  // eslint-disable-next-line no-control-regex
  const flat = name.replaceAll(/[/:\\\u0000-\u001F\u007F]/g, '_').trim();
  if (!flat || flat === '.' || flat === '..') return 'file';
  if (Buffer.byteLength(flat) <= MAX_NAME_BYTES) return flat;
  const extension = path.extname(flat).slice(0, 20);
  let stem = flat.slice(0, flat.length - path.extname(flat).length);
  while (Buffer.byteLength(stem + extension) > MAX_NAME_BYTES)
    stem = [...stem].slice(0, -1).join('');
  return stem + extension;
};

export const partialPath = (directory: string) =>
  path.join(directory, `.lobehub-${randomUUID()}.part`);

export const keepDownload = async (partial: string, directory: string, untrustedName: string) => {
  const name = safeFileName(untrustedName);
  const { ext, name: stem } = path.parse(name);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const target = path.join(directory, attempt === 1 ? name : `${stem} ${attempt}${ext}`);
    try {
      // rename() would replace a file created meanwhile; an exclusive clone cannot, and on APFS
      // costs no copy.
      await copyFile(partial, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    await rm(partial, { force: true });
    return target;
  }
  throw new Error(`Too many files named ${name}`);
};
