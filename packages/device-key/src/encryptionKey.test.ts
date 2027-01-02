import type * as fsPromises from 'node:fs/promises';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EncryptionKeyStore } from './encryptionKey';
import { createMachine } from './testing/machine';

/** Runs once, right after the next record was read and before anything is done with it. */
let afterRead: (() => Promise<unknown>) | undefined;

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof fsPromises>();
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      const run = afterRead;
      afterRead = undefined;
      try {
        return await fs.readFile(...args);
      } finally {
        await run?.();
      }
    },
  };
});

describe('EncryptionKeyStore', () => {
  let directory: string;
  beforeEach(async () => (directory = await mkdtemp(path.join(tmpdir(), 'encryption-key-'))));
  afterEach(() => rm(directory, { recursive: true }));

  it.each(['missing', 'damaged'])(
    'should take the key that the other app made since the record was %s',
    async (state) => {
      const { keys, native } = createMachine();
      const app = () => new EncryptionKeyStore({ directory, native });
      const slow = app();
      const fast = app();
      if (state === 'damaged') {
        await slow.ensure('device', 'secure-enclave');
        const [file] = await readdir(directory);
        await writeFile(path.join(directory, file), '{');
        keys.clear();
      }

      let made: string | undefined;
      afterRead = async () => (made = await fast.ensure('device', 'secure-enclave'));
      expect(await slow.ensure('device', 'secure-enclave')).toBe(made);

      const files = await readdir(directory);
      expect(files).toHaveLength(1);
      const record = JSON.parse(await readFile(path.join(directory, files[0]), 'utf8'));
      expect(record.publicKey).toBe(made);
      expect([...keys.keys()]).toEqual([record.keyId]);
    },
  );
});
