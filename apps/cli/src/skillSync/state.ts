import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { toRecord } from '@lobechat/utils/object';
import writeFileAtomic from 'write-file-atomic';

/** What a folder and its library skill had in common when they last matched. */
export interface SyncRecord {
  /** Other folders that held the same skill then, such as one per agent. They follow `dir`. */
  copies?: string[];
  /** No agent here was to have it: nothing was downloaded, and an automatic run leaves it alone. */
  declined?: boolean;
  /** The folder, with links resolved. */
  dir: string;
  /** `dir` was installed through a link from elsewhere, such as a project: never written to. */
  external?: boolean;
  /** `fingerprint` of the folder then: a different one now means local changes. */
  fingerprint: string;
  id: string;
  name: string;
  /** The library's version then: a higher one now means changes in the library. */
  version: number;
}

/** A file name for a value the server or the user chose. */
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

const isRecord = (value: unknown): value is SyncRecord => {
  const item = toRecord(value);
  return (
    ['dir', 'fingerprint', 'id', 'name'].every((key) => typeof item?.[key] === 'string') &&
    typeof item?.version === 'number' &&
    (item.copies === undefined || Array.isArray(item.copies))
  );
};

/**
 * Which folders follow which library skills on this computer. Kept per server,
 * account and workspace: the same folder may follow a skill in each of them.
 *
 * Each record is a file of its own, so two `lh` processes working on different
 * skills never write over each other's.
 */
export class SyncState {
  private readonly dir: string;

  constructor(root: string, scope: string) {
    this.dir = path.join(root, digest(scope));
  }

  list(): SyncRecord[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return names
      .filter((name) => name.endsWith('.json'))
      .sort()
      .flatMap((name) => {
        try {
          const record: unknown = JSON.parse(readFileSync(path.join(this.dir, name), 'utf8'));
          return isRecord(record) ? record : [];
        } catch {
          // Losing a link only means it is matched by name and content again.
          return [];
        }
      });
  }

  save(record: SyncRecord) {
    mkdirSync(this.dir, { recursive: true });
    writeFileAtomic.sync(this.fileOf(record.id), `${JSON.stringify(record, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  remove(id: string) {
    rmSync(this.fileOf(id), { force: true });
  }

  private fileOf(id: string) {
    return path.join(this.dir, `${digest(id)}.json`);
  }
}
