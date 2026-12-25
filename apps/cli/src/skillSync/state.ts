import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { toRecord } from '@lobechat/utils/object';
import writeFileAtomic from 'write-file-atomic';

/** What a folder and its library skill had in common when they last matched. */
export interface SyncRecord {
  /** Other folders that held the same skill then, such as one per agent. They follow `dir`. */
  copies?: string[];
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

type StoredState = Record<string, Record<string, SyncRecord>>;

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
 */
export class SyncState {
  constructor(
    private readonly file: string,
    private readonly scope: string,
  ) {}

  private read(): StoredState {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    try {
      return (toRecord(JSON.parse(raw)) ?? {}) as StoredState;
    } catch {
      // Losing the links only means they are matched by name and content again.
      return {};
    }
  }

  list(): SyncRecord[] {
    return Object.values(toRecord(this.read()[this.scope]) ?? {}).filter(isRecord);
  }

  // Read again on every write, so two `lh` processes only ever race on one skill.
  save(record: SyncRecord) {
    this.write((records) => ({ ...records, [record.id]: record }));
  }

  remove(id: string) {
    this.write(({ [id]: _removed, ...records }) => records);
  }

  private write(update: (records: Record<string, SyncRecord>) => Record<string, SyncRecord>) {
    const state = this.read();
    state[this.scope] = update(state[this.scope] ?? {});
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileAtomic.sync(this.file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  }
}
