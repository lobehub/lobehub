import { buildSkillUrl } from '@lobechat/builtin-tool-skills';
import { buildAgentSkillIdentifier } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { agents, workspaceMembers } from '@lobechat/database/schemas';
import type {
  SkillArchiveFile,
  SkillResourceMeta,
  SkillVersionOrigin,
  SkillVisibility,
  UserSkillVersionDetail,
} from '@lobechat/types';
import { and, eq, isNull } from 'drizzle-orm';
import matter from 'gray-matter';
import pMap from 'p-map';

import { AgentSkillModel } from '@/database/models/agentSkill';
import {
  AgentSkillRegistryModel,
  type OwnedSkillWithAgent,
  type RegistrySkill,
  type SkillPackage,
  type SkillVersionSummary,
} from '@/database/models/agentSkillRegistry';
import { WorkspaceModel } from '@/database/models/workspace';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { appEnv } from '@/envs/app';
import { safeMatterOptions } from '@/server/utils/safeMatterOptions';

import { renderSkillIndexContent, validateSkillName } from '../skillManagement/frontmatter';
import { packSkillArchive } from '../userSkill/archive';
import { skillRegistryStorage } from './storage';

/** Storage reads one package rebuild runs at once. */
const STORAGE_READ_CONCURRENCY = 5;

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

export class SkillRegistryError extends Error {
  constructor(
    public code: 'AGENT_NOT_FOUND' | 'FORBIDDEN' | 'INVALID' | 'NAME_TAKEN' | 'NOT_FOUND' | 'STALE',
    message: string,
  ) {
    super(message);
    this.name = 'SkillRegistryError';
  }
}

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
    if (seen.has(file.path))
      throw new SkillRegistryError('INVALID', `Skill file "${file.path}" is listed twice.`);
    seen.add(file.path);
  }
};

/**
 * Writes to the skill registry (`agent_skills` + versions + bindings).
 *
 * A skill's package is `SKILL.md` plus the files beside it. Every write
 * publishes the whole package as a new version: the zip is stored once by
 * hash (`skills/zip/<hash>.zip`, a `global_files` row), each file is stored by
 * content hash for `readReference`, and the version row plus the skill row's
 * current-content columns are written in one transaction.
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

  /**
   * The agent in the caller's scope, with the visibility its own skills mirror.
   *
   * An agent's own skills are part of the agent, so writing them takes the
   * right to manage the agent: in a workspace, its creator or a workspace
   * owner — the rule `assertWorkspaceRowManageable` applies to agents. Reading
   * one only takes reading the agent.
   */
  private resolveAgent = async (
    agentId: string,
    access: 'read' | 'write' = 'read',
  ): Promise<{ visibility: SkillVisibility }> => {
    const [agent] = await this.db
      .select({ userId: agents.userId, visibility: agents.visibility })
      .from(agents)
      .where(
        and(
          eq(agents.id, agentId),
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, agents),
        ),
      )
      .limit(1);
    if (!agent) throw new SkillRegistryError('AGENT_NOT_FOUND', `Agent not found: ${agentId}`);

    if (access === 'write' && this.workspaceId && agent.userId !== this.userId) {
      const [member] = await this.db
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, this.workspaceId),
            eq(workspaceMembers.userId, this.userId),
            isNull(workspaceMembers.deletedAt),
          ),
        )
        .limit(1);
      if (member?.role !== 'owner')
        throw new SkillRegistryError(
          'FORBIDDEN',
          "Only the agent's creator or a workspace owner can change this agent's skills.",
        );
    }

    return { visibility: (agent.visibility ?? 'public') as SkillVisibility };
  };

  /**
   * Zips and stores a package. Returns what a version snapshots and the skill
   * row mirrors.
   */
  private buildPackage = async (params: {
    body: string;
    description: string;
    files: { data: Uint8Array | string; path: string }[];
    name: string;
  }): Promise<SkillPackage> => {
    const skillMd = renderSkillIndexContent({
      bodyMarkdown: params.body,
      description: params.description,
      name: params.name,
    });
    const content = matter(skillMd, safeMatterOptions).content.trim();
    const { bytes, hash } = packSkillArchive(skillMd, params.files);

    await skillRegistryStorage.storeZip(this.owner(), hash, bytes);

    const resources: Record<string, SkillResourceMeta> = params.files.length
      ? await skillRegistryStorage.storeFiles(
          this.owner(),
          hash,
          new Map(
            params.files.map((file) => [
              file.path,
              Buffer.from(typeof file.data === 'string' ? file.data : file.data),
            ]),
          ),
        )
      : {};

    return {
      content,
      description: params.description,
      manifest: { description: params.description, name: params.name },
      resources,
      zipFileHash: hash,
    };
  };

  /** Reads every file of the current package back, by path. */
  private readFiles = async (
    resources: Record<string, SkillResourceMeta> | null,
  ): Promise<{ data: Uint8Array; path: string }[]> =>
    pMap(
      Object.entries(resources ?? {}),
      async ([path, meta]) => ({
        data:
          meta.content !== undefined
            ? new TextEncoder().encode(meta.content)
            : await skillRegistryStorage.readByHash(this.owner(), meta.fileHash),
        path,
      }),
      { concurrency: STORAGE_READ_CONCURRENCY },
    );

  /** Text files as read back; a file that is not UTF-8 is listed by size alone. */
  private readTextFiles = async (
    resources: Record<string, SkillResourceMeta> | null,
  ): Promise<SkillArchiveFile[]> => {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return (await this.readFiles(resources)).map(({ data, path }) => {
      try {
        return { content: decoder.decode(data), path, size: data.byteLength };
      } catch {
        return { binary: true, content: '', path, size: data.byteLength };
      }
    });
  };

  // ========== Library skill history ==========

  /**
   * A library skill with its current files and every version it published,
   * newest first: what a surface that walks a skill's history (a goal batch's
   * plan) reads. Undefined when the skill is not in the caller's library.
   */
  getLibrarySkillHistory = async (id: string) => {
    const skill = await new AgentSkillModel(this.db, this.userId, this.workspaceId).findById(id);
    if (!skill) return undefined;
    return {
      description: skill.description,
      files: await this.readTextFiles(skill.resources ?? null),
      id: skill.id,
      identifier: skill.identifier,
      latestVersion: skill.latestVersion ?? null,
      name: skill.name,
      versions: await this.model.listVersions(skill.id),
    };
  };

  /** One version of a library skill as it was published: `SKILL.md`'s body and its files. */
  getLibrarySkillVersion = async (
    id: string,
    version: number,
  ): Promise<UserSkillVersionDetail | undefined> => {
    const skill = await new AgentSkillModel(this.db, this.userId, this.workspaceId).findById(id);
    if (!skill) return undefined;
    const found = await this.model.findVersion(skill.id, version);
    if (!found) return undefined;
    return {
      content: found.content,
      files: await this.readTextFiles(found.resources ?? null),
      ...(found.note && { note: found.note }),
      ...(found.origin && { origin: { ...found.origin } }),
      version: found.version,
    };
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
    options: { includeFiles?: boolean; includeVersions?: boolean } = {},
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
      detail.files = (await this.readFiles(skill.resources)).map(({ data, path }) => {
        try {
          return { content: decoder.decode(data), path };
        } catch {
          return { content: '', path };
        }
      });
    }
    if (options.includeVersions) detail.versions = await this.model.listVersions(skill.id);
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
      files: files.map((file) => ({ data: file.content, path: file.path })),
      name,
    });

    try {
      return await this.model.createOwned({
        ...pkg,
        agentId: params.agentId,
        identifier: buildAgentSkillIdentifier(name),
        name,
        note: params.note,
        origin: params.origin,
        visibility,
      });
    } catch (error) {
      // A concurrent create of the same name loses on the unique index.
      if (
        (error as { code?: string; cause?: { code?: string } })?.code === '23505' ||
        (error as { cause?: { code?: string } })?.cause?.code === '23505'
      )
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
    for (const path of params.files?.remove ?? [])
      if (!skill.resources?.[path])
        throw new SkillRegistryError('INVALID', `Skill file "${path}" does not exist.`);

    const current = await this.readFiles(skill.resources);
    const byPath = new Map<string, Uint8Array | string>(current.map((f) => [f.path, f.data]));
    for (const path of params.files?.remove ?? []) byPath.delete(path);
    for (const file of upserts) byPath.set(file.path, file.content);

    const pkg = await this.buildPackage({
      body: params.body ?? skill.content ?? '',
      description: params.description ?? skill.description,
      files: [...byPath.entries()].map(([path, data]) => ({ data, path })),
      name: skill.name,
    });

    const baseVersion = params.baseVersion ?? skill.latestVersion ?? 0;
    const result = await this.model.publishVersion(skill.id, baseVersion, {
      ...pkg,
      note: params.note,
      origin: params.origin,
    });
    if (result === 'stale')
      throw new SkillRegistryError(
        'STALE',
        `The skill changed since version ${baseVersion}; read it again and reapply the change.`,
      );
    if (!result) throw new SkillRegistryError('NOT_FOUND', `Skill not found: ${skill.id}`);
    return result;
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

    const result = await this.model.publishVersion(skill.id, params.baseVersion, {
      content: target.content,
      description: target.manifest?.description ?? skill.description,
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
    return result;
  };

  /**
   * Deletes one of an agent's own skills with its version history. Takes the
   * right to manage the agent, as every other write here.
   */
  deleteAgentSkill = async (agentId: string, skillId: string): Promise<RegistrySkill> => {
    await this.resolveAgent(agentId, 'write');
    const row = await this.model.deleteOwned(agentId, skillId);
    if (!row) throw new SkillRegistryError('NOT_FOUND', `This agent has no skill ${skillId}.`);
    return row;
  };

  /** Moves an agent's own skill into the library; the agent keeps it through a binding. */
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
      const code =
        (error as { code?: string }).code ?? (error as { cause?: { code?: string } }).cause?.code;
      if (code === '23505')
        throw new SkillRegistryError(
          'NAME_TAKEN',
          'The skill library already has a skill with this name; rename one of them first.',
        );
      throw error;
    }
    if (!row) throw new SkillRegistryError('NOT_FOUND', `This agent has no skill ${skillId}.`);
    return row;
  };
}
