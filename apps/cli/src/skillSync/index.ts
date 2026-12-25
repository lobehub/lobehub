import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  localFingerprint,
  type LocalSkill,
  openLocalSkill,
  scanLocalSkills,
  SHARED_SKILLS_DIR,
} from './local';
import {
  findCredentialFiles,
  fingerprint,
  readFrontMatter,
  readSkillFolder,
  SKILL_MD,
} from './package';
import { errorCode, type RemotePackage, type RemoteSkill, type SkillLibrary } from './remote';
import type { SyncRecord, SyncState } from './state';
import { backUpFolder, linkIntoClaude, writeSkillFolder } from './writeFolder';

export type SkillState =
  /** Linked, and the same on both sides. */
  | 'synced'
  /** Linked, changed only here. */
  | 'local-changes'
  /** Linked, changed only in the library. */
  | 'cloud-changes'
  /** Changed on both sides, or two different skills with one name. */
  | 'conflict'
  | 'local-only'
  | 'cloud-only'
  /** Linked, and its folder is gone. */
  | 'missing-locally'
  /** Linked, and no longer in the library. */
  | 'deleted-in-cloud'
  /** Several folders hold different skills with this name. */
  | 'duplicate';

export interface SkillEntry {
  /** The folders of a `duplicate`. */
  duplicates?: string[];
  local?: LocalSkill;
  name: string;
  record?: SyncRecord;
  remote?: RemoteSkill;
  state: SkillState;
}

export type SyncAction =
  'blocked' | 'conflict' | 'failed' | 'pulled' | 'pushed' | 'skipped' | 'unchanged';

export interface SyncOutcome {
  action: SyncAction;
  /** Where the local changes a forced pull gave up were kept. */
  backup?: string;
  dir?: string;
  dryRun?: boolean;
  name: string;
  reason?: string;
  version?: number;
}

export interface SyncRequest {
  all?: boolean;
  allowSecrets?: boolean;
  dryRun?: boolean;
  force?: boolean;
  /** Skill names; `push` also takes folders. */
  names?: string[];
  note?: string;
}

const key = (name: string) => name.trim().toLowerCase();
const looksLikePath = (value: string) => /[/\\]/.test(value) || value === '.' || value === '..';

/** A folder name for a skill called `name`, which may hold spaces or characters a disk refuses. */
export const folderName = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}._-]+/gu, '-')
    .replaceAll(/^[.-]+|[.-]+$/g, '') || 'skill';

/** Keeps this computer's skill folders and the skill library in step. */
export class SkillSync {
  constructor(
    private readonly options: {
      backupRoot: string;
      home: string;
      library: SkillLibrary;
      state: SyncState;
    },
  ) {}

  /** Every skill on either side, by name, and how the two sides compare. */
  status = async (extra: LocalSkill[] = []): Promise<SkillEntry[]> => {
    const [remotes, scanned] = await Promise.all([
      this.options.library.list(),
      scanLocalSkills(this.options.home),
    ]);
    const records = this.options.state.list();

    const locals = new Map(scanned.map((skill) => [skill.realDir, skill]));
    for (const skill of extra) locals.set(skill.realDir, skill);
    // A folder outside the usual places stays linked once it was pushed by its path.
    for (const { dir } of records) {
      if (locals.has(dir) || !existsSync(path.join(dir, SKILL_MD))) continue;
      locals.set(dir, await openLocalSkill(dir));
    }

    const entries: SkillEntry[] = [];
    const taken = new Set<string>();
    const remoteById = new Map(remotes.map((remote) => [remote.id, remote]));

    for (const record of records) {
      const local =
        locals.get(record.dir) ??
        // Moved between agents' folders: the name still tells.
        [...locals.values()].find(
          ({ name, realDir }) =>
            key(name) === key(record.name) && !records.some(({ dir }) => dir === realDir),
        );
      const remote = remoteById.get(record.id);
      if (local) taken.add(local.realDir);
      remoteById.delete(record.id);
      if (!local && !remote) {
        this.options.state.remove(record.id);
        continue;
      }
      entries.push({
        local,
        name: remote?.name ?? local!.name,
        record,
        remote,
        state: await this.compareLinked(record, local, remote),
      });
    }

    const unlinked = new Map<string, LocalSkill[]>();
    for (const local of locals.values()) {
      if (taken.has(local.realDir)) continue;
      unlinked.set(key(local.name), [...(unlinked.get(key(local.name)) ?? []), local]);
    }
    const remoteByName = new Map([...remoteById.values()].map((item) => [key(item.name), item]));

    for (const [name, candidates] of unlinked) {
      const remote = remoteByName.get(name);
      if (remote) remoteByName.delete(name);
      entries.push(await this.compareUnlinked(candidates, extra, remote));
    }
    for (const remote of remoteByName.values())
      entries.push({ name: remote.name, remote, state: 'cloud-only' });

    return entries.sort((a, b) => a.name.localeCompare(b.name));
  };

  private compareLinked = async (
    record: SyncRecord,
    local?: LocalSkill,
    remote?: RemoteSkill,
  ): Promise<SkillState> => {
    if (!local) return 'missing-locally';
    if (!remote) return 'deleted-in-cloud';
    const changedHere = (await localFingerprint(local)) !== record.fingerprint;
    const changedThere = remote.version !== record.version;
    if (changedHere && changedThere) return 'conflict';
    if (changedHere) return 'local-changes';
    return changedThere ? 'cloud-changes' : 'synced';
  };

  /**
   * Folders nothing links yet. One that already equals the library's skill of
   * the same name counts as synced, as on a second computer that had a copy.
   */
  private compareUnlinked = async (
    candidates: LocalSkill[],
    preferred: LocalSkill[],
    remote?: RemoteSkill,
  ): Promise<SkillEntry> => {
    const named = candidates.find(({ realDir }) => preferred.some((p) => p.realDir === realDir));
    const local = named ?? candidates[0];
    const own = await localFingerprint(local);
    if (!named && candidates.length > 1) {
      const prints = await Promise.all(candidates.map(localFingerprint));
      if (prints.some((print) => print !== own))
        return {
          duplicates: candidates.map(({ dir }) => dir),
          name: local.name,
          remote,
          state: 'duplicate',
        };
    }
    if (!remote) return { local, name: local.name, state: 'local-only' };

    const { files, version } = await this.options.library.fetch(remote.id);
    return {
      local,
      name: remote.name,
      remote: { ...remote, version },
      state: fingerprint(files) === own ? 'synced' : 'conflict',
    };
  };

  /** Uploads folders to the library: the named ones, every one, or those already linked. */
  push = async (request: SyncRequest): Promise<SyncOutcome[]> => {
    const paths = (request.names ?? []).filter(looksLikePath);
    const opened = await Promise.all(paths.map(openLocalSkill));
    const entries = await this.status(opened);
    const names = (request.names ?? []).filter((name) => !looksLikePath(name));
    const chosen = names.length + opened.length > 0;

    const selected = chosen
      ? [
          ...opened.map(
            ({ realDir }) => entries.find(({ local }) => local?.realDir === realDir) as SkillEntry,
          ),
          ...this.find(entries, names),
        ]
      : entries.filter(
          ({ local, record, state }) =>
            state === 'duplicate' || (local && (record || request.all || state === 'synced')),
        );
    return this.each(selected, (entry) => this.pushOne(entry, request, chosen));
  };

  private pushOne = async (
    entry: SkillEntry,
    request: SyncRequest,
    chosen: boolean,
  ): Promise<SyncOutcome> => {
    const { local, name, record, remote, state } = entry;
    if (state === 'duplicate') return this.reportDuplicate(entry);
    if (!local) return { action: 'skipped', name, reason: 'It is not on this computer' };
    const dir = local.dir;
    if (state === 'synced') return this.link(entry);
    if (local.linkTarget && !record && !chosen)
      return {
        action: 'skipped',
        dir,
        name,
        reason: `It links to ${local.linkTarget}; name it to upload it anyway`,
      };
    if (state === 'deleted-in-cloud' && !chosen)
      return {
        action: 'skipped',
        dir,
        name,
        reason: 'It was deleted from the library; name it to upload it again',
      };
    if (state === 'cloud-changes' && !request.force)
      return { action: 'skipped', dir, name, reason: 'The library has a newer version; pull it' };
    if (state === 'conflict' && !request.force) return this.reportConflict(entry);

    const { files, outsideLinks } = await readSkillFolder(local.realDir);
    const frontMatter = readFrontMatter(new TextDecoder().decode(files.get(SKILL_MD)));
    if (!frontMatter.name || !frontMatter.description)
      return {
        action: 'blocked',
        dir,
        name,
        reason: `Its ${SKILL_MD} needs a name and a description at the top`,
      };
    if (!request.allowSecrets) {
      const exposed = findCredentialFiles(files);
      if (exposed.length > 0)
        return {
          action: 'blocked',
          dir,
          name,
          reason: `It may hold a key or password in ${exposed.join(', ')}; remove it, or pass --allow-secrets`,
        };
    }
    const reason =
      outsideLinks.length > 0
        ? `Left out links to other places: ${outsideLinks.join(', ')}`
        : undefined;
    if (request.dryRun) return { action: 'pushed', dir, dryRun: true, name, reason };

    try {
      const result = await this.options.library.publish(
        { files, name: frontMatter.name },
        {
          baseVersion: record?.version ?? remote?.version,
          force: request.force,
          id: remote?.id,
          note: request.note,
        },
      );
      if (record && record.id !== result.id) this.options.state.remove(record.id);
      this.remember(result, local.realDir, fingerprint(files));
      return {
        action: result.status === 'unchanged' ? 'unchanged' : 'pushed',
        dir,
        name: result.name,
        reason,
        version: result.version,
      };
    } catch (error) {
      // Someone published between the comparison above and this upload.
      if (errorCode(error) === 'CONFLICT')
        return { action: 'conflict', dir, name, reason: (error as Error).message };
      throw error;
    }
  };

  /** Writes library skills to this computer: the named ones, every one, or those already linked. */
  pull = async (request: SyncRequest): Promise<SyncOutcome[]> => {
    const entries = await this.status();
    const chosen = (request.names ?? []).length > 0;
    const selected = chosen
      ? this.find(entries, request.names!)
      : entries.filter(
          ({ record, remote, state }) =>
            remote && (request.all || (record && state !== 'missing-locally')),
        );
    return this.each(selected, (entry) => this.pullOne(entry, request));
  };

  private pullOne = async (entry: SkillEntry, request: SyncRequest): Promise<SyncOutcome> => {
    const { local, name, record, remote, state } = entry;
    if (!remote) return { action: 'skipped', dir: local?.dir, name, reason: 'Not in the library' };
    if (state === 'duplicate') return this.reportDuplicate(entry);
    if (state === 'synced') return this.link(entry);
    if (state === 'local-changes' && !request.force)
      return { action: 'skipped', dir: local!.dir, name, reason: 'It has changes to push' };
    if (state === 'conflict' && !request.force) return this.reportConflict(entry);
    if (local?.linkTarget)
      return {
        action: 'skipped',
        dir: local.dir,
        name,
        reason: `It links to ${local.linkTarget}, which a pull does not write to`,
      };

    const shared = path.join(this.options.home, SHARED_SKILLS_DIR);
    const dir = local?.realDir ?? path.join(shared, folderName(name));
    if (!local && existsSync(dir))
      return { action: 'conflict', dir, name, reason: 'Another skill already uses this folder' };
    if (request.dryRun)
      return { action: 'pulled', dir, dryRun: true, name, version: remote.version };

    const fetched = await this.options.library.fetch(remote.id);
    const givesUpChanges = local && (state === 'conflict' || state === 'local-changes');
    const backup = givesUpChanges
      ? await backUpFolder(local.realDir, this.options.backupRoot)
      : undefined;
    const previous = local ? (await readSkillFolder(local.realDir)).files.keys() : [];
    await writeSkillFolder(dir, fetched.files, previous);
    if (!local) await linkIntoClaude(this.options.home, dir);
    if (record) this.options.state.remove(record.id);
    this.remember(fetched, dir, fingerprint(fetched.files));
    return { action: 'pulled', backup, dir, name, version: fetched.version };
  };

  /** Brings every linked skill up to date in whichever direction it changed. */
  sync = async (request: Pick<SyncRequest, 'dryRun'> = {}): Promise<SyncOutcome[]> => {
    const linked = (await this.status()).filter(({ record }) => record);
    return this.each(linked, async (entry) => {
      switch (entry.state) {
        case 'local-changes': {
          return this.pushOne(entry, request, false);
        }
        case 'missing-locally': {
          return { action: 'skipped', name: entry.name, reason: 'Its folder was removed here' };
        }
        case 'deleted-in-cloud': {
          return {
            action: 'skipped',
            dir: entry.local?.dir,
            name: entry.name,
            reason: 'It was deleted from the library; the folder stays',
          };
        }
        default: {
          return this.pullOne(entry, request);
        }
      }
    });
  };

  private find = (entries: SkillEntry[], names: string[]): SkillEntry[] =>
    names.map((name) => {
      const entry = entries.find(
        (item) =>
          key(item.name) === key(name) ||
          item.remote?.id === name ||
          (!!item.local && path.basename(item.local.dir) === name),
      );
      if (!entry) throw new Error(`No skill named "${name}" here or in the library`);
      return entry;
    });

  /** One failure is one line in the report, not the end of the others. */
  private each = async (
    entries: SkillEntry[],
    run: (entry: SkillEntry) => Promise<SyncOutcome>,
  ): Promise<SyncOutcome[]> => {
    const outcomes: SyncOutcome[] = [];
    for (const entry of new Set(entries)) {
      outcomes.push(
        await run(entry).catch((error: unknown) => ({
          action: 'failed' as const,
          dir: entry.local?.dir,
          name: entry.name,
          reason: error instanceof Error ? error.message : String(error),
        })),
      );
    }
    return outcomes;
  };

  private link = async ({ local, name, record, remote }: SkillEntry): Promise<SyncOutcome> => {
    if (record?.dir !== local!.realDir)
      this.remember(remote!, local!.realDir, await localFingerprint(local!));
    return { action: 'unchanged', dir: local!.dir, name, version: remote!.version };
  };

  private remember = (
    { id, name, version }: RemotePackage | RemoteSkill,
    dir: string,
    print: string,
  ) => this.options.state.save({ dir, fingerprint: print, id, name, version });

  private reportConflict = ({ local, name, record }: SkillEntry): SyncOutcome => ({
    action: 'conflict',
    dir: local?.dir,
    name,
    reason: record
      ? 'Changed both here and in the library'
      : 'The library has a different skill with this name',
  });

  private reportDuplicate = ({ duplicates = [], name }: SkillEntry): SyncOutcome => ({
    action: 'conflict',
    name,
    reason: `Different skills share this name: ${duplicates.join(', ')}; push one by its folder`,
  });
}
