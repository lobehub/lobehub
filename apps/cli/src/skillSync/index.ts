import { existsSync } from 'node:fs';
import { realpath, rm } from 'node:fs/promises';
import path from 'node:path';

import type { LocalSkillAgentId } from '@lobechat/heterogeneous-agents/localSkillAgents';

import {
  type AgentAccess,
  agentAccess,
  detectAgents,
  type DetectedAgent,
  planSwitchOff,
  sharedFolder,
} from './agents';
import { localFingerprint, type LocalSkill, openLocalSkill, scanLocalSkills } from './local';
import {
  findCredentialFiles,
  fingerprint,
  readFrontMatter,
  readSkillFolder,
  SKILL_MD,
  type SkillFiles,
} from './package';
import { errorCode, type RemotePackage, type RemoteSkill, type SkillLibrary } from './remote';
import type { SyncRecord, SyncState } from './state';
import {
  backUpFolder,
  entryKind,
  linkSkill,
  moveFolder,
  setFolderAside,
  unlinkSkill,
  writeSkillFolder,
} from './writeFolder';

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
  /** Linked, and its folder, or the link that installed it, is gone. */
  | 'missing-locally'
  /** Linked, and no longer in the library. */
  | 'deleted-in-cloud'
  /** Several folders hold different skills with this name. */
  | 'duplicate'
  /** Its folder or its package could not be read, so nothing is known about it. */
  | 'unreadable';

export interface SkillEntry {
  /** Other folders with the same skill, such as one per agent. They get what `local` gets. */
  copies?: LocalSkill[];
  /** `cloud-only`, and it was chosen that no agent here gets it. */
  declined?: boolean;
  /** The folders of a `duplicate`. */
  duplicates?: string[];
  /** Every folder here that belongs to it, also those a sync leaves alone. */
  installed?: LocalSkill[];
  local?: LocalSkill;
  name: string;
  /** Why it is `unreadable`. */
  problem?: string;
  record?: SyncRecord;
  remote?: RemoteSkill;
  /** Something else has taken the place of the folder that was linked to `remote`. */
  replaces?: boolean;
  /** Set when the library's skill of this name already follows another folder: that one. */
  shadows?: string;
  state: SkillState;
}

type Comparison = Pick<
  SkillEntry,
  'copies' | 'duplicates' | 'installed' | 'local' | 'problem' | 'state'
>;

export type SyncAction =
  | 'blocked'
  | 'conflict'
  | 'failed'
  /** More agents here have it now. */
  | 'linked'
  | 'pulled'
  | 'pushed'
  /** It is no longer on this computer; the library keeps what it has. */
  | 'removed'
  | 'skipped'
  | 'unchanged'
  /** Fewer agents here have it now; the skill itself stays. */
  | 'unlinked';

/** Reasons a caller can act on, or word itself, without reading `reason`. */
export type SyncProblem =
  /** `files` may hold a key or password. */
  | 'credentials'
  /** The folder of this name here is not the library's skill, and nobody chose between them. */
  | 'different-skill'
  /** The folder a download would create already holds something else. */
  | 'folder-taken'
  /** It cannot be switched off for this agent alone. */
  | 'followed'
  /** `SKILL.md` has no name or no description. */
  | 'front-matter';

export interface SyncOutcome {
  action: SyncAction;
  /** Where the local changes a forced pull gave up, or a removed folder, were kept. */
  backup?: string;
  code?: SyncProblem;
  dir?: string;
  dryRun?: boolean;
  files?: string[];
  /** The library skill a `push` wrote, or found to be the same. */
  id?: string;
  name: string;
  reason?: string;
  version?: number;
}

export interface SyncRequest {
  /** Agents a download is for; without any, all that read the shared folder and Claude Code. */
  agents?: LocalSkillAgentId[];
  all?: boolean;
  allowSecrets?: boolean;
  dryRun?: boolean;
  force?: boolean;
  /** `sync` also downloads library skills this computer never had. */
  includeNew?: boolean;
  /** Skill names; `push` also takes folders. */
  names?: string[];
  note?: string;
  /** `unlink` only remembers the choice for skills that are not here, and touches no other. */
  onlyAbsent?: boolean;
}

/** States in which the folder here can be uploaded, be it after a decision. */
const UPLOADABLE = new Set<SkillState>([
  'conflict',
  'deleted-in-cloud',
  'local-changes',
  'local-only',
]);

const key = (name: string) => name.trim().toLowerCase();
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const joinReasons = (...reasons: (string | undefined)[]) =>
  reasons.filter(Boolean).join('. ') || undefined;
/** The folder itself sits in one that agents read, and not just a link to it. */
export const isInstalledFolder = ({ places, realDir }: LocalSkill) =>
  places.some(({ entry, folder }) => path.join(folder, entry) === realDir);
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
      /** Where `lh` keeps the skills it links into the folders agents read. */
      store: string;
    },
  ) {}

  private detected?: Promise<DetectedAgent[]>;
  private detectAgents = () => (this.detected ??= detectAgents(this.options.home));

  /** Every skill on either side, by name, and how the two sides compare. */
  status = async (extra: LocalSkill[] = []): Promise<SkillEntry[]> => {
    const [remotes, scanned] = await Promise.all([
      this.options.library.list(),
      scanLocalSkills(this.options.home, this.options.store),
    ]);
    const saved = this.options.state.list();
    const records = saved.filter(({ declined }) => !declined);

    const locals = new Map(scanned.map((skill) => [skill.realDir, skill]));
    // One that is installed too keeps what the scan knows, such as being a link.
    for (const skill of extra) if (!locals.has(skill.realDir)) locals.set(skill.realDir, skill);
    // A folder outside the usual places stays linked once it was pushed by its path.
    const linkedDirs = new Set(records.flatMap(({ copies = [], dir }) => [dir, ...copies]));
    // One that was a link does not: without the link it is no longer installed.
    const external = new Set(records.flatMap((record) => (record.external ? record.dir : [])));
    for (const dir of linkedDirs) {
      if (locals.has(dir) || external.has(dir) || !existsSync(path.join(dir, SKILL_MD))) continue;
      const skill = await openLocalSkill(dir).catch(() => undefined);
      if (skill) locals.set(dir, skill);
    }

    const entries: SkillEntry[] = [];
    const taken = new Set<string>();
    const remoteById = new Map(remotes.map((remote) => [remote.id, remote]));
    const declined = new Set(saved.flatMap((record) => (record.declined ? record.id : [])));
    for (const id of declined) if (!remoteById.has(id)) this.options.state.remove(id);
    const linkedTo = new Map<string, string>();
    const replaced = new Set<string>();

    for (const record of records) {
      const remote = remoteById.get(record.id);
      const known = [record.dir, ...(record.copies ?? [])].flatMap((dir) => locals.get(dir) ?? []);
      const sameName = [...locals.values()].filter(
        ({ name, realDir }) => key(name) === key(record.name) && !linkedDirs.has(realDir),
      );
      if (known.length === 0) {
        const moved = await this.findMoved(record, sameName);
        if (moved) known.push(...sameName.splice(sameName.indexOf(moved), 1));
        else if (!remote) {
          this.options.state.remove(record.id);
          continue;
        } else if (sameName.length > 0) {
          // Its folder is gone and something else has the name: no reason to follow that.
          replaced.add(record.id);
          continue;
        }
      }
      const compared = await this.compareLinked(record, known, sameName, extra, remote);
      for (const { realDir } of [...known, ...(compared.copies ?? [])]) taken.add(realDir);
      if (compared.local) linkedTo.set(record.id, compared.local.dir);
      entries.push({ ...compared, name: remote?.name ?? known[0].name, record, remote });
    }

    const unlinked = new Map<string, LocalSkill[]>();
    for (const local of locals.values()) {
      if (taken.has(local.realDir)) continue;
      unlinked.set(key(local.name), [...(unlinked.get(key(local.name)) ?? []), local]);
    }
    const remoteByName = new Map(remotes.map((item) => [key(item.name), item]));
    const linkedIds = new Set(records.map(({ id }) => id));

    for (const [name, candidates] of unlinked) {
      const remote = remoteByName.get(name);
      entries.push({
        ...(await this.compareUnlinked(candidates, extra, remote)),
        name: remote?.name ?? candidates[0].name,
        remote,
        replaces: !!remote && replaced.has(remote.id),
        shadows: remote && linkedTo.get(remote.id),
      });
    }
    for (const remote of remotes) {
      if (linkedIds.has(remote.id) || unlinked.has(key(remote.name))) continue;
      entries.push({
        ...(declined.has(remote.id) && { declined: true }),
        name: remote.name,
        remote,
        state: 'cloud-only',
      });
    }

    return entries.sort((a, b) => a.name.localeCompare(b.name));
  };

  /** The folder of a record under another agent, told by its content: a name alone can be anyone's. */
  private findMoved = async (record: SyncRecord, sameName: LocalSkill[]) => {
    for (const skill of sameName) {
      const print = await localFingerprint(skill).catch(() => undefined);
      if (print === record.fingerprint) return skill;
    }
  };

  /**
   * `known` are the folders the record names. Another folder of the same name joins
   * them while it holds what was last in sync: that content is safe in the library.
   */
  private compareLinked = async (
    record: SyncRecord,
    known: LocalSkill[],
    sameName: LocalSkill[],
    preferred: LocalSkill[],
    remote?: RemoteSkill,
  ): Promise<Comparison> => {
    if (known.length === 0) return { state: 'missing-locally' };
    let installed = known;
    const isPreferred = ({ realDir }: LocalSkill) => preferred.some((p) => p.realDir === realDir);
    try {
      const prints = new Map<LocalSkill, string>();
      for (const skill of known) prints.set(skill, await localFingerprint(skill));
      for (const skill of sameName) {
        // A project's own folder is not one to write to. An unreadable one is reported by itself.
        const print = skill.linkTarget
          ? undefined
          : await localFingerprint(skill).catch(() => undefined);
        if (print === record.fingerprint) prints.set(skill, print);
      }
      const all = [...prints.keys()];
      installed = all;
      const edited = all.filter((skill) => prints.get(skill) !== record.fingerprint);
      const named = all.find(isPreferred);
      if (!named && new Set(edited.map((skill) => prints.get(skill))).size > 1)
        return { duplicates: edited.map(({ dir }) => dir), installed, state: 'duplicate' };

      const local = named ?? edited[0] ?? all[0];
      const print = prints.get(local);
      const copies = all.filter(
        (skill) =>
          skill !== local &&
          !skill.linkTarget &&
          [print, record.fingerprint].includes(prints.get(skill) as string),
      );
      const changedHere = print !== record.fingerprint;
      if (!remote) return { copies, installed, local, state: 'deleted-in-cloud' };
      const changedThere = remote.version !== record.version;
      if (changedHere && changedThere) return { copies, installed, local, state: 'conflict' };
      if (changedHere) return { copies, installed, local, state: 'local-changes' };
      return { copies, installed, local, state: changedThere ? 'cloud-changes' : 'synced' };
    } catch (error) {
      return {
        installed,
        local: known.find(isPreferred) ?? known[0],
        problem: messageOf(error),
        state: 'unreadable',
      };
    }
  };

  /**
   * Folders nothing links yet. One that already equals the library's skill of
   * the same name counts as synced, as on a second computer that had a copy.
   */
  private compareUnlinked = async (
    candidates: LocalSkill[],
    preferred: LocalSkill[],
    remote?: RemoteSkill,
  ): Promise<Comparison> => {
    const named = candidates.find(({ realDir }) => preferred.some((p) => p.realDir === realDir));
    const local = named ?? candidates.find(({ linkTarget }) => !linkTarget) ?? candidates[0];
    try {
      const prints = new Map<LocalSkill, string>();
      for (const skill of candidates) prints.set(skill, await localFingerprint(skill));
      const own = prints.get(local);
      if (!named && [...prints.values()].some((print) => print !== own))
        return {
          duplicates: candidates.map(({ dir }) => dir),
          installed: candidates,
          state: 'duplicate',
        };

      const copies = candidates.filter(
        (skill) => skill !== local && !skill.linkTarget && prints.get(skill) === own,
      );
      if (!remote) return { copies, installed: candidates, local, state: 'local-only' };
      const { files } = await this.options.library.fetch(remote.id);
      const state = fingerprint(files) === own ? 'synced' : 'conflict';
      return { copies, installed: candidates, local, state };
    } catch (error) {
      return { installed: candidates, local, problem: messageOf(error), state: 'unreadable' };
    }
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
          ...opened.map(({ dir, realDir }) => {
            const entry = entries.find(({ copies = [], local }) =>
              [local, ...copies].some((skill) => skill?.realDir === realDir),
            );
            if (!entry) throw new Error(`${dir} shares its name with another folder named here`);
            return entry;
          }),
          ...this.find(entries, names),
        ]
      : entries.filter(({ local, record, replaces, shadows, state }) =>
          request.all
            ? local || state === 'duplicate'
            : !shadows &&
              ((local && record) || replaces || ['duplicate', 'synced'].includes(state)),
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
    if (state === 'unreadable') return this.reportUnreadable(entry);
    if (!local) return { action: 'skipped', name, reason: 'It is not on this computer' };
    const dir = local.dir;
    if (state === 'synced') return this.follow(entry, request);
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
        code: 'front-matter',
        dir,
        name,
        reason: `Its ${SKILL_MD} needs a name and a description at the top`,
      };
    if (!request.allowSecrets) {
      const exposed = findCredentialFiles(files);
      if (exposed.length > 0)
        return {
          action: 'blocked',
          code: 'credentials',
          dir,
          files: exposed,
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
          // Without a skill to compare with, there is no version this was made from.
          baseVersion: remote && (record?.version ?? remote.version),
          force: request.force,
          id: remote?.id,
          note: request.note,
        },
      );
      if (record && record.id !== result.id) this.options.state.remove(record.id);
      const { copies, problem } = await this.updateCopies(entry, files);
      this.remember(result, local, fingerprint(files), copies);
      return {
        action: result.status === 'unchanged' ? 'unchanged' : 'pushed',
        dir,
        id: result.id,
        name: result.name,
        reason: joinReasons(reason, problem),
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
    await this.requireAgents(request.agents);
    const entries = await this.status();
    const chosen = (request.names ?? []).length > 0;
    const selected = chosen
      ? this.find(entries, request.names!)
      : entries.filter(
          ({ record, remote, replaces, state }) =>
            remote && (request.all || replaces || (record && state !== 'missing-locally')),
        );
    return this.each(selected, (entry) => this.pullOne(entry, request));
  };

  private pullOne = async (entry: SkillEntry, request: SyncRequest): Promise<SyncOutcome> => {
    const { local, name, remote, state } = entry;
    if (!remote) return { action: 'skipped', dir: local?.dir, name, reason: 'Not in the library' };
    if (state === 'duplicate') return this.reportDuplicate(entry);
    if (state === 'unreadable') return this.reportUnreadable(entry);
    if (state === 'synced') {
      const outcome = await this.follow(entry, request);
      return (await this.showAgain(entry, request)) ?? outcome;
    }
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

    const folder = folderName(name);
    const dir = local?.realDir ?? path.join(this.options.store, folder);
    const links = local ? [] : await this.linkFolders(request.agents);
    if (!local) {
      const taken = await this.findTaken(
        folder,
        [this.options.store, ...links.map((link) => link.folder)],
        new Set(links.flatMap((link) => (link.optional ? link.folder : []))),
      );
      if (taken) return this.reportTaken(name, taken);
    }
    if (request.dryRun)
      return { action: 'pulled', dir, dryRun: true, name, version: remote.version };

    const fetched = await this.options.library.fetch(remote.id);
    const givesUpChanges = local && (state === 'conflict' || state === 'local-changes');
    const backup = givesUpChanges
      ? await backUpFolder(local.realDir, this.options.backupRoot)
      : undefined;
    const previous = local ? (await readSkillFolder(local.realDir)).files.keys() : [];
    await writeSkillFolder(dir, fetched.files, previous);
    const { copies, problem } = await this.updateCopies(entry, fetched.files);
    // A folder beside the linked one joins it by content on the next run.
    if (!entry.shadows)
      this.remember(fetched, { realDir: dir }, fingerprint(fetched.files), copies);
    // The folder holds the library's skill now, whatever it was before.
    const shown = local && (await this.showAgain({ ...entry, state: 'synced' }, request));
    if (!local) await this.linkInto(links, folder, dir);
    return {
      action: 'pulled',
      backup,
      dir: links[0] ? path.join(links[0].folder, folder) : dir,
      name,
      reason: joinReasons(problem, shown?.action === 'conflict' ? shown.reason : undefined),
      version: fetched.version,
    };
  };

  /** Brings every linked skill up to date in whichever direction it changed. */
  sync = async (
    request: Pick<SyncRequest, 'dryRun' | 'includeNew'> = {},
  ): Promise<SyncOutcome[]> => {
    const linked = (await this.status()).filter(
      ({ declined, record, replaces, shadows, state }) =>
        record ||
        replaces ||
        (shadows && state !== 'synced') ||
        // One removed here has a record, so it does not come back.
        (request.includeNew && state === 'cloud-only' && !declined),
    );
    return this.each(linked, async (entry) => {
      if (entry.shadows)
        return {
          action: 'skipped',
          dir: entry.local?.dir,
          name: entry.name,
          reason: `${(entry.duplicates ?? [entry.local!.dir]).join(', ')} holds something else under this name and was left alone; the library follows ${entry.shadows}`,
        };
      switch (entry.state) {
        case 'local-changes': {
          return this.pushOne(entry, request, false);
        }
        case 'missing-locally': {
          return {
            action: 'skipped',
            name: entry.name,
            reason: 'It was removed from this computer',
          };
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

  /** The agents found here, and which of them have the skill. */
  accessOf = async ({ installed = [] }: SkillEntry): Promise<AgentAccess[]> =>
    agentAccess(installed, await this.detectAgents());

  /** Gives skills to agents on this computer, downloading the ones it does not have. */
  link = async (names: string[], agents: LocalSkillAgentId[], request: SyncRequest = {}) => {
    await this.requireAgents(agents);
    return this.each(this.find(await this.status(), names), (entry) =>
      this.switchOn(entry, { ...request, agents }),
    );
  };

  /** Takes skills away from agents on this computer. The skill stays, here and in the library. */
  unlink = async (names: string[], agents: LocalSkillAgentId[], request: SyncRequest = {}) => {
    await this.requireAgents(agents);
    return this.each(this.find(await this.status(), names), (entry) =>
      this.switchOff(entry, { ...request, agents }),
    );
  };

  private switchOn = async (entry: SkillEntry, request: SyncRequest): Promise<SyncOutcome> => {
    const { installed = [], local, name, record, remote, state } = entry;
    if (state === 'duplicate') return this.reportDuplicate(entry);
    if (state === 'unreadable') return this.reportUnreadable(entry);
    if (!local)
      return remote
        ? this.pullOne(entry, request)
        : { action: 'skipped', name, reason: 'It is not on this computer' };
    // Giving out the folder would hand over another skill than the one asked for.
    if (state === 'conflict' && !record) return this.reportConflict(entry);

    const agents = await this.detectAgents();
    const missing = new Set(agentAccess(installed, agents).flatMap(({ id, on }) => (on ? [] : id)));
    const folders = agents
      .filter(({ id }) => request.agents?.includes(id) && missing.has(id))
      .map(({ own }) => ({ folder: own }));
    const { dir } = local;
    if (folders.length === 0) return { action: 'unchanged', dir, name };
    const linkName = path.basename(dir);
    const taken = await this.findTaken(
      linkName,
      folders.map(({ folder }) => folder),
    );
    if (taken) return this.reportTaken(name, taken);
    if (!request.dryRun) await this.linkInto(folders, linkName, local.realDir);
    return { action: 'linked', dir, dryRun: request.dryRun, name };
  };

  /**
   * Removes a skill from the folders the agents read. A real folder among them moves to
   * the store, what linked to it follows, and an agent that shared it keeps it through a
   * link of its own. One that is only in the library, switched off for everyone, is not
   * downloaded by an automatic run either.
   */
  private switchOff = async (entry: SkillEntry, request: SyncRequest): Promise<SyncOutcome> => {
    const { copies = [], installed = [], local, name, record, state } = entry;
    if (request.onlyAbsent && state !== 'cloud-only')
      return { action: 'unchanged', dir: local?.dir, name };
    if (state === 'duplicate') return this.reportDuplicate(entry);
    if (state === 'unreadable') return this.reportUnreadable(entry);
    const agents = await this.detectAgents();
    if (!local) {
      const forEveryone = agents.every(({ id }) => request.agents?.includes(id));
      return state === 'cloud-only' && forEveryone
        ? this.decline(entry, request)
        : { action: 'skipped', name, reason: 'It is not on this computer' };
    }

    const { dir } = local;
    const nameOf = (id: LocalSkillAgentId) => agents.find((agent) => agent.id === id)?.name ?? id;
    const plan = planSwitchOff(installed, agents, request.agents ?? []);
    if (plan.lockedBy)
      return {
        action: 'blocked',
        code: 'followed',
        dir,
        name,
        reason: `${nameOf(plan.lockedBy)} has it in a folder they both read; switch it off there too`,
      };
    if (plan.removeFrom.size === 0) return { action: 'unchanged', dir, name };

    const leaves = ({ folder }: { folder: string }) => plan.removeFrom.has(folder);
    const pathOf = (place: LocalSkill['places'][number]) => path.join(place.folder, place.entry);
    const shown = installed.find(({ places }) => places.some(leaves))!;
    const linkName = shown.places.find(leaves)!.entry;
    const taken = await this.findTaken(
      linkName,
      plan.compensate.map(({ own }) => own),
    );
    if (taken) return this.reportTaken(name, taken);
    if (request.dryRun) return { action: 'unlinked', dir, dryRun: true, name };

    const uproots = (skill: LocalSkill) =>
      skill.places.some((place) => leaves(place) && pathOf(place) === skill.realDir);
    const own = [local, ...copies].filter(({ linkTarget }) => !linkTarget);
    const survivor = own.find((skill) => !uproots(skill));
    /** Where each folder that moved is now; a second copy is gone, and the other stands in. */
    const moved = new Map<string, string>();
    for (const skill of installed.filter(uproots)) {
      const kept = survivor?.realDir ?? [...moved.values()][0];
      const spare =
        !!kept && (await localFingerprint(skill)) === (await localFingerprint({ realDir: kept }));
      if (spare) {
        await backUpFolder(skill.realDir, this.options.backupRoot);
        await rm(skill.realDir, { force: true, recursive: true });
        moved.set(skill.realDir, kept);
      } else {
        const target = await this.freeStorePath(path.basename(skill.realDir));
        await moveFolder(skill.realDir, target);
        moved.set(skill.realDir, target);
      }
    }
    const now = (realDir: string) => moved.get(realDir) ?? realDir;

    for (const skill of installed) {
      for (const place of skill.places) {
        if (pathOf(place) === skill.realDir) continue;
        if (leaves(place)) await unlinkSkill(pathOf(place));
        else if (moved.has(skill.realDir)) {
          await unlinkSkill(pathOf(place));
          await linkSkill(place.folder, place.entry, now(skill.realDir));
        }
      }
    }
    await this.linkInto(
      plan.compensate.map(({ own: folder }) => ({ folder })),
      linkName,
      now(shown.realDir),
    );
    // Without any link a skill kept in a project would be out of sight for good.
    for (const skill of installed) {
      if (!skill.linkTarget || skill.places.some((place) => !leaves(place))) continue;
      if (skill === shown && plan.compensate.length > 0) continue;
      const target = await this.freeStorePath(skill.places[0].entry);
      await linkSkill(path.dirname(target), path.basename(target), skill.realDir);
    }

    if (record && moved.size > 0) {
      const recorded = [...new Set([record.dir, ...(record.copies ?? [])].map(now))];
      const { copies: _, ...rest } = record;
      this.options.state.save({
        ...rest,
        dir: recorded[0],
        ...(recorded.length > 1 && { copies: recorded.slice(1) }),
      });
    }
    return { action: 'unlinked', dir: now(local.realDir), name };
  };

  /**
   * Takes skills off this computer: every folder of one that is named, or just the folder
   * that is given. Folders move to the backups. One that is only linked to, such as in a
   * project, stays where it is and loses its links. The library is not touched.
   */
  remove = async (names: string[], request: Pick<SyncRequest, 'dryRun'> = {}) => {
    const entries = await this.status();
    const chosen = new Map<SkillEntry, Set<LocalSkill>>();
    for (const name of names) {
      const real = looksLikePath(name) && (await realpath(path.resolve(name)).catch(() => name));
      const isMeant = ({ realDir }: LocalSkill) => !real || realDir === real;
      const entry = real
        ? entries.find(({ installed }) => installed?.some(isMeant))
        : this.find(entries, [name])[0];
      if (!entry) throw new Error(`${name} is not a skill on this computer`);
      const folders = (entry.installed ?? []).filter(isMeant);
      chosen.set(entry, new Set([...(chosen.get(entry) ?? []), ...folders]));
    }
    return this.each([...chosen.keys()], (entry) =>
      this.removeFolders(entry, [...chosen.get(entry)!], request),
    );
  };

  private removeFolders = async (
    entry: SkillEntry,
    folders: LocalSkill[],
    { dryRun }: SyncRequest,
  ): Promise<SyncOutcome> => {
    const { installed = [], name, record, remote, shadows } = entry;
    if (folders.length === 0)
      return { action: 'skipped', name, reason: 'It is not on this computer' };
    const { dir } = folders[0];
    if (dryRun) return { action: 'removed', dir, dryRun, name };

    let backup: string | undefined;
    for (const skill of folders) {
      for (const { entry: link, folder } of skill.places) {
        const place = path.join(folder, link);
        if (place !== skill.realDir) await unlinkSkill(place);
      }
      if (isInstalledFolder(skill))
        backup = await setFolderAside(skill.realDir, this.options.backupRoot);
    }

    const gone = new Set(folders.map(({ realDir }) => realDir));
    if (installed.every(({ realDir }) => gone.has(realDir))) {
      // Otherwise an automatic run would bring it right back.
      if (remote && !shadows) this.decline({ ...entry, declined: false }, {});
      else if (record) this.options.state.remove(record.id);
    } else if (record) {
      const { copies = [], dir: recorded, external, ...rest } = record;
      const [first, ...others] = [recorded, ...copies].filter((item) => !gone.has(item));
      if (first)
        this.options.state.save({
          ...rest,
          dir: first,
          ...(others.length > 0 && { copies: others }),
          ...(external && first === recorded && { external }),
        });
      // One outside the usual places is still there, and would be followed again. For the
      // others the next comparison looks for the same content in what is left.
      else if (folders.some(({ places }) => places.length === 0))
        this.options.state.remove(record.id);
    }
    return { action: 'removed', backup, dir, name };
  };

  /** Remembers that nobody here was to get a library skill, until someone is given it. */
  private decline = (
    { declined, name, remote }: SkillEntry,
    { dryRun }: SyncRequest,
  ): SyncOutcome => {
    if (declined) return { action: 'unchanged', name };
    if (!dryRun)
      this.options.state.save({
        declined: true,
        // Where it would be; an `lh` that does not know `declined` takes it for removed.
        dir: path.join(this.options.store, folderName(name)),
        fingerprint: '',
        id: remote!.id,
        name,
        version: remote!.version,
      });
    return { action: 'unlinked', dryRun, name };
  };

  /** Asked for by name, a skill no agent has is given to agents again. */
  private showAgain = async (
    entry: SkillEntry,
    request: SyncRequest,
  ): Promise<SyncOutcome | undefined> => {
    if (request.agents) {
      const outcome = await this.switchOn(entry, request);
      return outcome.action === 'unchanged' ? undefined : outcome;
    }
    const { installed = [], local, name } = entry;
    const places = installed.flatMap((skill) => skill.places);
    const store = await realpath(this.options.store).catch(() => undefined);
    const hidden = places.length > 0 && places.every(({ folder }) => folder === store);
    if (!request.names?.length || !local || !hidden) return;

    const folders = await this.linkFolders();
    const linkName = path.basename(local.dir);
    const taken = await this.findTaken(linkName, [folders[0].folder]);
    if (taken) return this.reportTaken(name, taken);
    if (!request.dryRun) await this.linkInto(folders, linkName, local.realDir);
    return { action: 'linked', dir: local.dir, dryRun: request.dryRun, name };
  };

  /**
   * The folders a download is linked into: those of the agents asked for, or else the
   * shared one and Claude Code's, which does not read it.
   */
  private linkFolders = async (
    ids?: LocalSkillAgentId[],
  ): Promise<{ folder: string; optional?: boolean }[]> => {
    const agents = await this.detectAgents();
    if (ids) return agents.filter(({ id }) => ids.includes(id)).map(({ own }) => ({ folder: own }));
    const shared = await sharedFolder(this.options.home);
    return [
      { folder: shared },
      ...agents
        .filter((agent) => !agent.shared && agent.own !== shared)
        .map(({ own }) => ({ folder: own, optional: true })),
    ];
  };

  /** Links into every folder that has room for the name. */
  private linkInto = async (folders: { folder: string }[], entry: string, dir: string) => {
    for (const folder of new Set(folders.map((item) => item.folder))) {
      if (!(await this.findTaken(entry, [folder]))) await linkSkill(folder, entry, dir);
    }
  };

  /** The first place where something else has the name. A link to nothing gives way. */
  private findTaken = async (entry: string, folders: string[], optional = new Set<string>()) => {
    for (const folder of folders) {
      if (optional.has(folder)) continue;
      const kind = await entryKind(path.join(folder, entry));
      if (kind && kind !== 'broken-link') return path.join(folder, entry);
    }
  };

  private freeStorePath = async (base: string) => {
    for (let index = 1; ; index += 1) {
      const target = path.join(this.options.store, index === 1 ? base : `${base}-${index}`);
      if (!(await entryKind(target))) return target;
    }
  };

  private requireAgents = async (ids: LocalSkillAgentId[] = []) => {
    const found = (await this.detectAgents()).map(({ id }) => id);
    const missing = ids.filter((id) => !found.includes(id));
    if (missing.length === 0) return;
    throw new Error(
      `Not found on this computer: ${missing.join(', ')}. Agents here: ${found.join(', ') || 'none'}`,
    );
  };

  private reportTaken = (name: string, dir: string): SyncOutcome => ({
    action: 'conflict',
    code: 'folder-taken',
    dir,
    name,
    reason: 'Another skill already uses this folder',
  });

  /** Files that would stop an upload, by the folder that could be uploaded. */
  exposedFiles = async ({
    duplicates = [],
    local,
    state,
  }: SkillEntry): Promise<Map<string, string[]>> => {
    const dirs =
      state === 'duplicate' ? duplicates : local && UPLOADABLE.has(state) ? [local.dir] : [];
    const exposed = new Map<string, string[]>();
    for (const dir of dirs) {
      const folder = await readSkillFolder(dir).catch(() => undefined);
      const files = folder ? findCredentialFiles(folder.files) : [];
      if (files.length > 0) exposed.set(dir, files);
    }
    return exposed;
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
          reason: messageOf(error),
        })),
      );
    }
    return outcomes;
  };

  private follow = async (
    { copies = [], local, name, record, remote, shadows }: SkillEntry,
    { dryRun }: SyncRequest,
  ): Promise<SyncOutcome> => {
    const dirs = [local!, ...copies].map(({ realDir }) => realDir);
    const linked = record ? [record.dir, ...(record.copies ?? [])] : [];
    const sameDirs = dirs.length === linked.length && dirs.every((dir) => linked.includes(dir));
    if (!dryRun && !shadows && !sameDirs)
      this.remember(remote!, local!, await localFingerprint(local!), dirs.slice(1));
    return {
      action: 'unchanged',
      dir: local!.dir,
      id: remote!.id,
      name,
      version: remote!.version,
    };
  };

  /**
   * Gives the other folders of a skill the same files. Their content was in sync or
   * equal to `local`, so nothing is lost. One that fails is no longer followed, and
   * shows up as a different skill of this name.
   */
  private updateCopies = async ({ copies = [] }: SkillEntry, files: SkillFiles) => {
    const updated: string[] = [];
    const failed: string[] = [];
    for (const { dir, realDir } of copies) {
      try {
        const previous = (await readSkillFolder(realDir)).files;
        if (fingerprint(previous) !== fingerprint(files))
          await writeSkillFolder(realDir, files, previous.keys());
        updated.push(realDir);
      } catch (error) {
        failed.push(`${dir} was not updated: ${messageOf(error)}`);
      }
    }
    return { copies: updated, problem: failed.join('; ') || undefined };
  };

  private remember = (
    { id, name, version }: RemotePackage | RemoteSkill,
    { linkTarget, realDir }: Pick<LocalSkill, 'linkTarget' | 'realDir'>,
    print: string,
    copies: string[] = [],
  ) =>
    this.options.state.save({
      ...(copies.length > 0 && { copies }),
      dir: realDir,
      ...(linkTarget && { external: true }),
      fingerprint: print,
      id,
      name,
      version,
    });

  private reportUnreadable = ({ local, name, problem }: SkillEntry): SyncOutcome => ({
    action: 'failed',
    dir: local?.dir,
    name,
    reason: problem,
  });

  private reportConflict = ({ local, name, record }: SkillEntry): SyncOutcome => ({
    action: 'conflict',
    ...(!record && { code: 'different-skill' }),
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
