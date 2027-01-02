import { buildSkillUrl } from '@lobechat/builtin-tool-skills';
import { buildAgentSkillIdentifier, REALTIME_USER_TOPICS } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { agents } from '@lobechat/database/schemas';
import type { SkillResourceMeta, SkillVersionOrigin, SkillVisibility } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import matter from 'gray-matter';
import pMap from 'p-map';

import {
  AgentSkillRegistryModel,
  type MovableSkill,
  type OwnedSkillWithAgent,
  type RegistrySkill,
  type SkillMoveBlocker,
  type SkillPackage,
  type SkillVersionSummary,
} from '@/database/models/agentSkillRegistry';
import { WorkspaceModel } from '@/database/models/workspace';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { appEnv } from '@/envs/app';
import { emitChange, scopeRecipients } from '@/server/services/realtime';
import { canPerformResourceAction } from '@/server/services/resourcePermission';
import { safeMatterOptions } from '@/server/utils/safeMatterOptions';

import { namesObjectBuiltIn } from '../skill/packageFiles';
import { createPackageReader, PACKAGE_READ_CONCURRENCY } from '../skill/packageReader';
import { renderSkillIndexContent, validateSkillName } from '../skillManagement/frontmatter';
import { mergeText } from './mergeText';
import { skillRegistryStorage } from './storage';

/** Times an update is re-applied on a newer version before it gives up as STALE. */
const UPDATE_REBASE_ATTEMPTS = 3;

/** A file beside `SKILL.md`, by its path inside the package. */
export interface SkillFileInput {
  /** UTF-8 text of the file. */
  content: string;
  /** Relative path, e.g. `scripts/check.py`. */
  path: string;
}

export interface SkillFileEdits {
  /** Paths to drop. */
  remove?: string[];
  /** Files to add or replace, by path. */
  upsert?: SkillFileInput[];
}

/** A skill as the authoring tool and the UI read it. */
export interface RegistrySkillDetail extends RegistrySkill {
  /** Text of every file beside `SKILL.md`; binary files carry an empty string. */
  files?: SkillFileInput[];
  versions?: SkillVersionSummary[];
}

/** Part of a skill as its latest version has it. */
export interface SkillLatestText {
  content: string;
  /** `SKILL.md` or the path of a file beside it. */
  path: string;
  version: number;
}

/** What an update writes, once settled against the latest version. */
interface SkillUpdateContent {
  body?: string;
  upserts: SkillFileInput[];
}

interface SkillUpdateConflict {
  latest?: SkillLatestText;
  /** What both changed, for the message. */
  what: string;
}

export class SkillRegistryError extends Error {
  constructor(
    public code:
      'AGENT_NOT_FOUND' | 'FORBIDDEN' | 'INVALID' | 'IN_USE' | 'NAME_TAKEN' | 'NOT_FOUND' | 'STALE',
    message: string,
    /** `STALE` only: the text that is there now, so the caller can redo its edit on it. */
    public latest?: SkillLatestText,
  ) {
    super(message);
    this.name = 'SkillRegistryError';
  }
}

const isUniqueViolation = (error: unknown) => {
  const { cause, code } = (error ?? {}) as { cause?: { code?: string }; code?: string };
  return code === '23505' || cause?.code === '23505';
};

/** Notes and logs, where two entries added at one spot can both stay. */
const isProse = (path: string) => /\.(?:md|mdx|txt)$/i.test(path);

const resourcesEqual = (
  a?: Record<string, SkillResourceMeta> | null,
  b?: Record<string, SkillResourceMeta> | null,
): boolean => {
  const left = a ?? {};
  const right = b ?? {};
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) &&
      left[key].fileHash === right[key].fileHash &&
      left[key].size === right[key].size &&
      left[key].content === right[key].content,
  );
};

const isSafeRelativePath = (path: string) =>
  !!path &&
  !path.startsWith('/') &&
  !path.includes('\\') &&
  !path.split('/').some((segment) => !segment || segment === '.' || segment === '..') &&
  path !== 'SKILL.md';

const assertFiles = (files: SkillFileInput[]) => {
  const seen = new Set<string>();
  for (const file of files) {
    if (!isSafeRelativePath(file.path))
      throw new SkillRegistryError(
        'INVALID',
        `Invalid skill file path "${file.path}": use a relative path such as scripts/run.py (SKILL.md itself is the body).`,
      );
    if (namesObjectBuiltIn(file.path))
      throw new SkillRegistryError(
        'INVALID',
        `Invalid skill file path "${file.path}": path segments cannot be __proto__, constructor or prototype.`,
      );
    if (seen.has(file.path))
      throw new SkillRegistryError('INVALID', `Skill file "${file.path}" is listed twice.`);
    seen.add(file.path);
  }
};

/**
 * Writes to the skill registry (`agent_skills` + versions + bindings).
 *
 * A skill's package is `SKILL.md` plus the files beside it. Each write stores
 * only the added/changed files by content hash (`skills/source_files/blobs/<hash>`)
 * and records the immutable version snapshot in one transaction without
 * rebuilding a zip; zipped archives are materialized lazily when execution or
 * download asks for them.
 */
export class SkillRegistryService {
  private db: LobeChatDatabase;
  private userId: string;
  private workspaceId?: string;
  private model: AgentSkillRegistryModel;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.model = new AgentSkillRegistryModel(db, userId, workspaceId);
  }

  private owner = () => ({ db: this.db, userId: this.userId, workspaceId: this.workspaceId });

  /** Tell the clients that list this agent's own skills to read them again. */
  private announce = <T>(skill: T): T => {
    emitChange(REALTIME_USER_TOPICS.agentSkills, scopeRecipients(this.owner()));
    return skill;
  };

  /**
   * The agent in the caller's scope, with the visibility its own skills mirror.
   *
   * An agent's own skills are part of the agent's configuration, so reading
   * one takes reading the agent, and every write (create / update / rollback /
   * delete / promote) takes edit access to it — the same `edit` rule the
   * agent's other settings answer to, so a member granted edit on a shared
   * agent can maintain its skills.
   */
  private resolveAgent = async (
    agentId: string,
    access: 'read' | 'write' = 'read',
  ): Promise<{ visibility: SkillVisibility }> => {
    const [agent] = await this.db
      .select({
        slug: agents.slug,
        userId: agents.userId,
        virtual: agents.virtual,
        visibility: agents.visibility,
        workspaceId: agents.workspaceId,
      })
      .from(agents)
      .where(
        and(
          eq(agents.id, agentId),
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, agents),
        ),
      )
      .limit(1);
    if (!agent) throw new SkillRegistryError('AGENT_NOT_FOUND', `Agent not found: ${agentId}`);

    if (access === 'write' && this.workspaceId) {
      const allowed = await canPerformResourceAction({
        action: 'edit',
        db: this.db,
        meta: agent,
        resourceId: agentId,
        resourceType: 'agent',
        userId: this.userId,
        workspaceId: this.workspaceId,
      });
      if (!allowed)
        throw new SkillRegistryError(
          'FORBIDDEN',
          "You don't have edit access to this agent, so you can't change its skills.",
        );
    }

    return { visibility: (agent.visibility ?? 'public') as SkillVisibility };
  };

  /**
   * Builds a version package incrementally: renders `SKILL.md`, stores only the
   * upserted files as content-addressed blobs, and merges them onto the
   * untouched entries of `current` without re-reading unchanged files or
   * packing a zip synchronously.
   */
  private buildPackage = async (params: {
    body: string;
    /** Files of the version this one replaces; untouched entries are carried over directly. */
    current?: Record<string, SkillResourceMeta> | null;
    description: string;
    name: string;
    /** Paths to remove from `current`. */
    remove?: string[];
    /** Files added or replaced by this write. */
    upserts?: { data: Uint8Array | string; path: string }[];
  }): Promise<SkillPackage> => {
    const skillMd = renderSkillIndexContent({
      bodyMarkdown: params.body,
      description: params.description,
      name: params.name,
    });
    const content = matter(skillMd, safeMatterOptions).content.trim();

    const resources: Record<string, SkillResourceMeta> = { ...params.current };
    for (const path of params.remove ?? []) delete resources[path];

    const upserts = params.upserts ?? [];
    if (upserts.length > 0) {
      const stored = await skillRegistryStorage.storeFiles(
        this.owner(),
        null,
        new Map(
          upserts.map((file) => [
            file.path,
            Buffer.from(typeof file.data === 'string' ? file.data : file.data),
          ]),
        ),
        params.current,
      );
      Object.assign(resources, stored);
    }

    return {
      content,
      description: params.description,
      manifest: { description: params.description, name: params.name },
      resources,
      zipFileHash: null,
    };
  };

  /** Reads files of a package back, by path; `zipFileHash` is the zip that holds them all. */
  private readFiles = async (
    resources: Record<string, SkillResourceMeta> | null,
    zipFileHash?: string | null,
  ): Promise<{ data: Uint8Array; path: string }[]> => {
    const files = Object.entries(resources ?? {});
    const read = await createPackageReader({
      files: files.map(([, meta]) => meta),
      findUrlsByHashes: (hashes) => skillRegistryStorage.findUrlsByHashes(this.owner(), hashes),
      readByHash: (hash) => skillRegistryStorage.readByHash(this.owner(), hash),
      readByUrl: (url) => skillRegistryStorage.readByUrl(this.owner(), url),
      zipFileHash,
    });
    return pMap(files, async ([path, meta]) => ({ data: await read(meta), path }), {
      concurrency: PACKAGE_READ_CONCURRENCY,
    });
  };

  // ========== Agent-owned skills ==========

  listAgentSkills = async (agentId: string): Promise<RegistrySkill[]> => {
    await this.resolveAgent(agentId);
    return this.model.listOwned(agentId);
  };

  /** Every agent-owned skill the caller can see, across the agents they can read. */
  listAllAgentSkills = async (): Promise<OwnedSkillWithAgent[]> => this.model.listAllOwned();

  getAgentSkill = async (
    agentId: string,
    target: { id?: string; name?: string },
    options: { includeFiles?: boolean; includeVersions?: boolean; versionLimit?: number } = {},
  ): Promise<RegistrySkillDetail> => {
    await this.resolveAgent(agentId);
    const skill = await this.model.findOwned(agentId, target);
    if (!skill)
      throw new SkillRegistryError(
        'NOT_FOUND',
        `This agent has no skill ${target.name ? `named "${target.name}"` : target.id}.`,
      );

    const detail: RegistrySkillDetail = { ...skill };
    if (options.includeFiles) {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      detail.files = (await this.readFiles(skill.resources, skill.zipFileHash)).map(
        ({ data, path }) => {
          try {
            return { content: decoder.decode(data), path };
          } catch {
            return { content: '', path };
          }
        },
      );
    }
    if (options.includeVersions)
      detail.versions = await this.model.listVersions(
        skill.id,
        options.versionLimit ? { limit: options.versionLimit } : undefined,
      );
    return detail;
  };

  /** Creates an agent's own skill, `SKILL.md` and files together, at version 1. */
  /**
   * The skill's own page, `/:workspaceSlug?/skills/:id`. Best effort: without
   * the app origin, or a workspace whose slug cannot be read, there is none.
   */
  buildSkillPageUrl = async (id: string): Promise<string | undefined> => {
    let origin: string | undefined;
    try {
      origin = appEnv.APP_URL;
    } catch {
      origin = process.env.APP_URL;
    }
    if (!origin) return undefined;
    if (!this.workspaceId) return buildSkillUrl(origin, id);

    try {
      const workspace = await new WorkspaceModel(this.db, this.userId).findById(this.workspaceId);
      return workspace?.slug
        ? buildSkillUrl(origin, id, { workspaceSlug: workspace.slug })
        : undefined;
    } catch (error) {
      console.error('[SkillRegistryService] Failed to resolve workspace slug:', error);
      return undefined;
    }
  };

  /**
   * Finds which agent owns a skill, for links that carry only the skill id
   * (`/skills/:id`). Reading it takes reading that agent, as {@link getAgentSkill}.
   */
  locateAgentSkill = async (id: string): Promise<{ agentId: string; id: string; name: string }> => {
    const skill = await this.model.findOwnedById(id);
    if (!skill?.ownerAgentId)
      throw new SkillRegistryError('NOT_FOUND', `No agent owns a skill ${id}.`);
    await this.resolveAgent(skill.ownerAgentId);
    return { agentId: skill.ownerAgentId, id: skill.id, name: skill.name };
  };

  createAgentSkill = async (params: {
    agentId: string;
    body: string;
    description: string;
    files?: SkillFileInput[];
    name: string;
    note?: string;
    origin?: SkillVersionOrigin;
    summary?: string;
  }): Promise<RegistrySkill> => {
    const { visibility } = await this.resolveAgent(params.agentId, 'write');
    let name: string;
    try {
      name = validateSkillName(params.name);
    } catch (error) {
      throw new SkillRegistryError('INVALID', (error as Error).message);
    }
    const files = params.files ?? [];
    assertFiles(files);

    // A skill written from a conversation must say why its first version
    // exists, as every later version does.
    if (params.origin?.kind === 'agent' && !params.note?.trim())
      throw new SkillRegistryError(
        'INVALID',
        'A new skill needs a note: one line on why this version exists.',
      );

    if (await this.model.findOwned(params.agentId, { name }))
      throw new SkillRegistryError(
        'NAME_TAKEN',
        `This agent already has a skill named "${name}"; update it instead, or pick another name.`,
      );

    const pkg = await this.buildPackage({
      body: params.body,
      description: params.description,
      name,
      upserts: files.map((file) => ({ data: file.content, path: file.path })),
    });

    try {
      return this.announce(
        await this.model.createOwned({
          ...pkg,
          agentId: params.agentId,
          identifier: buildAgentSkillIdentifier(name),
          name,
          note: params.note,
          origin: params.origin,
          summary: params.summary,
          visibility,
        }),
      );
    } catch (error) {
      // A concurrent create of the same name loses on the unique index.
      if (isUniqueViolation(error))
        throw new SkillRegistryError(
          'NAME_TAKEN',
          `This agent already has a skill named "${name}"; update it instead, or pick another name.`,
        );
      throw error;
    }
  };

  /**
   * Publishes the next version of an agent's own skill: a new body and/or
   * description, and file edits applied to the current package. `baseVersion`
   * guards against overwriting a write the caller has not seen; it defaults to
   * the version just read.
   */
  updateAgentSkill = async (params: {
    agentId: string;
    baseVersion?: number;
    body?: string;
    description?: string;
    files?: SkillFileEdits;
    note?: string;
    origin?: SkillVersionOrigin;
    summary?: string;
    target: { id?: string; name?: string };
  }): Promise<RegistrySkill> => {
    await this.resolveAgent(params.agentId, 'write');
    const skill = await this.model.findOwned(params.agentId, params.target);
    if (!skill)
      throw new SkillRegistryError(
        'NOT_FOUND',
        `This agent has no skill ${params.target.name ? `named "${params.target.name}"` : params.target.id}.`,
      );
    if (params.body === undefined && params.description === undefined && !params.files)
      throw new SkillRegistryError(
        'INVALID',
        'Nothing to update: pass body, description or files.',
      );
    // A write from a conversation must say why the version exists: the history
    // is where the next run learns what changed and why.
    if (params.origin?.kind === 'agent' && !params.note?.trim())
      throw new SkillRegistryError(
        'INVALID',
        'A skill update needs a note: one line on why this version exists.',
      );

    const upserts = params.files?.upsert ?? [];
    assertFiles(upserts);

    // Another write may land between reading the skill and publishing. The
    // edit is re-applied on the newer version: files that write left alone are
    // taken as they are, and a text both changed is merged line by line, so
    // concurrent runs of one agent do not keep bouncing each other with STALE.
    // Only edits to the same lines are refused.
    // The base is what the caller saw: the version just read when it names
    // none. It must stay fixed across retries, or a retry would rebase onto the
    // racing write unchecked and silently overwrite it.
    const baseVersion = params.baseVersion ?? skill.latestVersion ?? 0;
    let target = skill;
    for (let attempt = 0; ; attempt++) {
      const latest = target.latestVersion ?? 0;
      let edit: SkillUpdateContent = { body: params.body, upserts };
      if (baseVersion !== latest) {
        const rebased = await this.rebaseUpdate(target, baseVersion, params);
        if ('conflict' in rebased)
          throw new SkillRegistryError(
            'STALE',
            `The skill changed since version ${baseVersion} (${rebased.conflict.what} changed in version ${latest}); reapply the change on the latest version.`,
            rebased.conflict.latest,
          );
        edit = rebased;
      }

      for (const path of params.files?.remove ?? [])
        if (!target.resources?.[path])
          throw new SkillRegistryError('INVALID', `Skill file "${path}" does not exist.`);

      const pkg = await this.buildPackage({
        body: edit.body ?? target.content ?? '',
        current: target.resources,
        description: params.description ?? target.description,
        name: target.name,
        remove: params.files?.remove,
        upserts: edit.upserts.map((file) => ({ data: file.content, path: file.path })),
      });

      // Short-circuit no-op updates so identical rewrites do not churn versions or lock rows.
      if (
        pkg.content === (target.content ?? '') &&
        pkg.description === target.description &&
        resourcesEqual(target.resources, pkg.resources)
      ) {
        return target;
      }

      const droppedZips: string[] = [];
      const result = await this.model.publishVersion(target.id, latest, {
        ...pkg,
        droppedZips,
        note: params.note,
        origin: params.origin,
        summary: params.summary,
      });
      if (result !== 'stale') {
        if (!result) throw new SkillRegistryError('NOT_FOUND', `Skill not found: ${target.id}`);
        await skillRegistryStorage.releaseZips(this.owner(), droppedZips);
        return this.announce(result);
      }

      const reread = await this.model.findOwned(params.agentId, { id: target.id });
      if (!reread || attempt + 1 >= UPDATE_REBASE_ATTEMPTS)
        throw new SkillRegistryError(
          'STALE',
          `The skill changed since version ${baseVersion}; read it again and reapply the change.`,
        );
      target = reread;
    }
  };

  /**
   * Settles an update based on `baseVersion` against a later version. What only
   * one of them changed is taken from that one; a text both changed is merged
   * line by line. Edits to the same lines, the description, a removed or a
   * binary file, or a base version that cannot be read, are a conflict.
   */
  private rebaseUpdate = async (
    latest: RegistrySkill,
    baseVersion: number,
    params: { body?: string; description?: string; files?: SkillFileEdits },
  ): Promise<SkillUpdateContent | { conflict: SkillUpdateConflict }> => {
    const base = await this.model.findVersion(latest.id, baseVersion);
    if (!base) return { conflict: { what: `version ${baseVersion} is not available, and it` } };

    const isUnchanged = (path: string) =>
      base.resources?.[path]?.fileHash === latest.resources?.[path]?.fileHash;
    const latestBody = latest.content ?? '';
    const descriptionChanged =
      params.description !== undefined &&
      (base.manifest?.description ?? '') !== (latest.description ?? '');
    const bodyChanged = params.body !== undefined && (base.content ?? '') !== latestBody;

    // A retry on the latest version is not checked against `baseVersion` again.
    // So the text goes along only when it is all this update has to be redone
    // on; with more parts changed, the caller has to read the whole skill.
    const paths = [
      ...(params.files?.remove ?? []),
      ...(params.files?.upsert ?? []).map((file) => file.path),
    ];
    const changedParts =
      Number(descriptionChanged) +
      Number(bodyChanged) +
      paths.filter((path) => !isUnchanged(path)).length;
    const conflictOn = (path: string, what: string, content?: string) => ({
      conflict: {
        ...(content !== undefined &&
          changedParts === 1 && {
            latest: { content, path, version: latest.latestVersion ?? 0 },
          }),
        what,
      },
    });

    if (descriptionChanged)
      return conflictOn('description', 'the description', latest.description ?? '');

    let { body } = params;
    if (body !== undefined && bodyChanged) {
      body = mergeText(base.content ?? '', body, latestBody, { keepBothInsertions: true });
      if (body === undefined) return conflictOn('SKILL.md', 'SKILL.md', latestBody);
    }

    for (const path of params.files?.remove ?? [])
      if (!isUnchanged(path)) return conflictOn(path, `"${path}"`);

    const upserts: SkillFileInput[] = [];
    for (const file of params.files?.upsert ?? []) {
      if (isUnchanged(file.path)) {
        upserts.push(file);
        continue;
      }

      const [before, now] = await Promise.all([
        this.readText(base.resources, file.path),
        this.readText(latest.resources, file.path),
      ]);
      const content =
        before === undefined || now === undefined
          ? undefined
          : mergeText(before, file.content, now, {
              keepBothInsertions: isProse(file.path),
            });
      if (content === undefined) return conflictOn(file.path, `"${file.path}"`, now);
      upserts.push({ content, path: file.path });
    }

    return { body, upserts };
  };

  /** One file of a version as text; undefined when it is absent or binary. */
  private readText = async (
    resources: Record<string, SkillResourceMeta> | null | undefined,
    path: string,
  ): Promise<string | undefined> => {
    const meta = resources?.[path];
    if (!meta) return undefined;

    const [file] = await this.readFiles({ [path]: meta });
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(file.data);
    } catch {
      return undefined;
    }
  };

  /**
   * Publishes an earlier version's package again as the next version of an
   * agent's own skill (origin `{ kind: 'rollback', fromVersion }`), reusing the
   * stored content, manifest, files and zip as they are. `baseVersion` is the
   * version the caller expects to be latest — e.g. the one a refine published —
   * so a write published since then is not silently overwritten (`STALE`).
   */
  rollbackAgentSkill = async (params: {
    agentId: string;
    baseVersion: number;
    note?: string;
    skillId: string;
    toVersion: number;
  }): Promise<RegistrySkill> => {
    await this.resolveAgent(params.agentId, 'write');
    const skill = await this.model.findOwned(params.agentId, { id: params.skillId });
    if (!skill)
      throw new SkillRegistryError('NOT_FOUND', `This agent has no skill ${params.skillId}.`);

    const target = await this.model.findVersion(skill.id, params.toVersion);
    if (!target)
      throw new SkillRegistryError(
        'NOT_FOUND',
        `Skill "${skill.name}" has no version ${params.toVersion}.`,
      );

    const droppedZips: string[] = [];
    const result = await this.model.publishVersion(skill.id, params.baseVersion, {
      content: target.content,
      description: target.manifest?.description ?? skill.description,
      droppedZips,
      manifest: target.manifest,
      note: params.note ?? `Rolled back to version ${params.toVersion}.`,
      origin: { fromVersion: params.toVersion, kind: 'rollback' },
      resources: target.resources ?? {},
      zipFileHash: target.zipFileHash,
    });
    if (result === 'stale')
      throw new SkillRegistryError(
        'STALE',
        `Skill "${skill.name}" changed after version ${params.baseVersion}; it was not rolled back.`,
      );
    if (!result) throw new SkillRegistryError('NOT_FOUND', `Skill not found: ${skill.id}`);
    await skillRegistryStorage.releaseZips(this.owner(), droppedZips);
    return this.announce(result);
  };

  /**
   * Deletes one of an agent's own skills with its version history. Takes edit
   * access to the agent, as every other write here.
   */
  deleteAgentSkill = async (agentId: string, skillId: string): Promise<RegistrySkill> => {
    await this.resolveAgent(agentId, 'write');
    const row = await this.model.deleteOwned(agentId, skillId);
    if (!row) throw new SkillRegistryError('NOT_FOUND', `This agent has no skill ${skillId}.`);
    return this.announce(row);
  };

  /**
   * What stands in the way of making a library skill this agent's own, for the
   * dialog that offers it; undefined when nothing does. Takes edit access to the
   * agent, like the move. The caller checks the right to manage the skill.
   */
  checkMoveToAgent = async (
    agentId: string,
    skill: MovableSkill,
  ): Promise<SkillMoveBlocker | undefined> => {
    const { visibility } = await this.resolveAgent(agentId, 'write');
    return this.model.checkMoveToAgent(agentId, skill, visibility);
  };

  /**
   * Makes a library skill one agent's own, the reverse of
   * {@link promoteAgentSkill}: the same row, files and history, no longer in the
   * library. Refused (`IN_USE`) while another agent, or the
   * visitors of its share, use the skill. The caller
   * checks the right to manage the skill.
   */
  moveSkillToAgent = async (agentId: string, skillId: string): Promise<RegistrySkill> => {
    const { visibility } = await this.resolveAgent(agentId, 'write');
    const nameTaken = () =>
      new SkillRegistryError(
        'NAME_TAKEN',
        'This agent already has a skill of its own with this name; rename one of them first.',
      );

    let result: Awaited<ReturnType<AgentSkillRegistryModel['moveToAgent']>>;
    try {
      result = await this.model.moveToAgent({
        agentId,
        identifier: buildAgentSkillIdentifier,
        skillId,
        visibility,
      });
    } catch (error) {
      // The agent got a skill of this name after the check.
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    }
    if (!result) throw new SkillRegistryError('NOT_FOUND', `Skill not found: ${skillId}`);
    if ('skill' in result) return this.announce(result.skill);

    switch (result.blocker.kind) {
      case 'name-taken': {
        throw nameTaken();
      }
      case 'other-member': {
        throw new SkillRegistryError(
          'FORBIDDEN',
          'Another member added this skill, so a private agent cannot take it.',
        );
      }
      case 'in-use': {
        const { agents: users, hidden } = result.blocker;
        throw new SkillRegistryError(
          'IN_USE',
          `${users.length + hidden} other agent(s), or the visitors of their share, use this skill; turn it off for them first.`,
        );
      }
    }
  };

  /** Moves an agent's own skill into the library; the agent keeps it turned on. */
  promoteAgentSkill = async (
    agentId: string,
    skillId: string,
    visibility: SkillVisibility,
  ): Promise<RegistrySkill> => {
    await this.resolveAgent(agentId, 'write');
    let row: RegistrySkill | undefined;
    try {
      row = await this.model.promoteToLibrary(agentId, skillId, visibility);
    } catch (error) {
      // The library already has a skill of this name (unique per owner / workspace).
      if (isUniqueViolation(error))
        throw new SkillRegistryError(
          'NAME_TAKEN',
          'The skill library already has a skill with this name; rename one of them first.',
        );
      throw error;
    }
    if (!row) throw new SkillRegistryError('NOT_FOUND', `This agent has no skill ${skillId}.`);
    return this.announce(row);
  };
}
