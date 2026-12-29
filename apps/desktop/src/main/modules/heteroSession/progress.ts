import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { SessionUploadPosition } from '@lobechat/heterogeneous-agents/importPayload';

import { isUnderRoot } from './files';

export type SessionSkipReason =
  /** went on in LobeHub: the terminal's messages would mix into it */
  | 'continued'
  /** holds nothing to import */
  | 'empty'
  /** older than the switch, with the history left out */
  | 'history'
  /** its directory is ignored */
  | 'ignored'
  /** already another topic */
  | 'linked'
  /** a LobeHub run or a script, not a person's session */
  | 'programmatic'
  /** its topic was deleted */
  | 'trashed';

/** What this computer knows about one transcript. */
export interface SessionProgress {
  /** consecutive failed uploads */
  attempts?: number;
  error?: string;
  mtimeMs: number;
  /** its end was held back, so it is due again without a change to the file */
  open?: boolean;
  position?: SessionUploadPosition;
  size: number;
  skipped?: SessionSkipReason;
  title?: string;
  topicId?: string;
}

/** These hold whatever is written to the file later. */
const FINAL_SKIPS = new Set<SessionSkipReason | undefined>(['continued', 'linked', 'programmatic']);
/** These follow from settings, so changing those asks again. */
const SETTING_SKIPS = new Set<SessionSkipReason | undefined>(['history', 'ignored']);

export const isFinallySkipped = (progress?: SessionProgress) => FINAL_SKIPS.has(progress?.skipped);

/**
 * How far each transcript of one account was uploaded, by file path. Losing it costs a
 * second look at every file and nothing else: the server knows what it has.
 */
export class SyncProgress {
  private dirty = false;
  private constructor(
    private file: string,
    private sessions: Map<string, SessionProgress>,
  ) {}

  static async load(file: string): Promise<SyncProgress> {
    let sessions: Record<string, SessionProgress> = {};
    try {
      sessions = JSON.parse(await readFile(file, 'utf8')).sessions ?? {};
    } catch {
      /* first run, or a damaged file */
    }
    const loaded = new SyncProgress(file, new Map(Object.entries(sessions)));
    loaded.forgetFailures();
    return loaded;
  }

  get(filePath: string) {
    return this.sessions.get(filePath);
  }

  set(filePath: string, progress: SessionProgress) {
    this.sessions.set(filePath, progress);
    this.dirty = true;
  }

  values() {
    return [...this.sessions].map(([filePath, progress]) => ({ filePath, ...progress }));
  }

  /** Transcripts the CLI cleaned up have nothing left to upload. */
  keepOnly(filePaths: Set<string>, root: string) {
    for (const filePath of this.sessions.keys())
      if (isUnderRoot(filePath, root) && !filePaths.has(filePath))
        this.dirty = this.sessions.delete(filePath);
  }

  forgetSettingSkips() {
    for (const [filePath, { skipped }] of this.sessions)
      if (SETTING_SKIPS.has(skipped)) this.dirty = this.sessions.delete(filePath);
  }

  /** Failed sessions start over with all their attempts. */
  forgetFailures() {
    for (const [filePath, { attempts: _, error, ...progress }] of this.sessions)
      if (error) this.set(filePath, { ...progress, open: true });
  }

  async save() {
    if (!this.dirty) return;
    this.dirty = false;
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    await writeFile(
      temporary,
      JSON.stringify({ sessions: Object.fromEntries(this.sessions), version: 1 }),
    );
    await rename(temporary, this.file);
  }
}
