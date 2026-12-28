import {
  hasSelfUpdateSection,
  withLearningLog,
} from '@lobechat/builtin-tool-skills/executionRuntime';
import type { LobeChatDatabase } from '@lobechat/database';
import { sha256 } from 'js-sha256';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import type { RegistrySkill } from '@/database/models/agentSkillRegistry';
import { isUuid } from '@/database/utils/uuid';

import { SkillRegistryError, SkillRegistryService } from '../skillRegistry';
import { SKILL_INDEX_FILENAME } from './constants';
import { renderSkillIndexContent, validateSkillName } from './frontmatter';
import { SkillManagementDocumentService } from './SkillManagementDocumentService';
import type {
  CreateSkillInput,
  GetSkillInput,
  ListSkillsInput,
  RenameSkillInput,
  ReplaceSkillIndexInput,
  SkillDetail,
  SkillDocumentRef,
  SkillSummary,
  SkillTargetSnapshot,
} from './types';

type LegacySkillService = Pick<
  SkillManagementDocumentService,
  'getSkill' | 'listSkills' | 'readSkillTargetSnapshot' | 'renameSkill' | 'replaceSkillIndex'
>;

type RegistrySkillService = Pick<
  SkillRegistryService,
  'createAgentSkill' | 'getAgentSkill' | 'listAgentSkills' | 'updateAgentSkill'
>;

type SourceDocumentModel = Pick<
  AgentDocumentModel,
  'delete' | 'findById' | 'updateDocumentIdentity'
>;

/** Dependency overrides for focused tests. */
export interface SkillManagementServiceDeps {
  agentDocumentModel?: SourceDocumentModel;
  legacyService?: LegacySkillService;
  registryService?: RegistrySkillService;
}

type ResolvedSkill =
  { kind: 'document'; skill: SkillDetail } | { kind: 'registry'; skill: RegistrySkill };

/**
 * Returns the reason when an error means the caller may not change the agent's
 * skills (the registry allows writes only to members with edit access to the
 * agent), so background callers can skip the write instead of failing.
 */
export const getSkillWriteForbiddenReason = (error: unknown): string | undefined =>
  error instanceof SkillRegistryError && error.code === 'FORBIDDEN' ? error.message : undefined;

/**
 * The registry skill was created from a document, but the document could not
 * be moved to the recycle bin afterwards. The skill exists (`skill`); the
 * document is still in the tree and should be removed by hand.
 */
export class SkillSourceDocumentRemovalError extends Error {
  constructor(
    public skill: SkillDetail,
    public sourceAgentDocumentId: string,
    cause: unknown,
  ) {
    super(
      `Skill "${skill.name}" was created, but its source document could not be moved to the recycle bin: ${
        cause instanceof Error ? cause.message : String(cause)
      }. Delete the document by hand.`,
      { cause },
    );
    this.name = 'SkillSourceDocumentRemovalError';
  }
}

const isMissing = (error: unknown) =>
  error instanceof SkillRegistryError &&
  (error.code === 'NOT_FOUND' || error.code === 'AGENT_NOT_FOUND');

const registryRef = (skill: RegistrySkill, filename: string): SkillDocumentRef => ({
  agentDocumentId: skill.id,
  documentId: skill.id,
  filename,
  title: skill.name,
});

const toRegistrySummary = (skill: RegistrySkill): SkillSummary => ({
  bundle: registryRef(skill, skill.name),
  description: skill.description,
  index: registryRef(skill, SKILL_INDEX_FILENAME),
  name: skill.name,
  store: 'registry',
  title: skill.name,
  version: skill.latestVersion ?? 0,
});

const renderRegistrySkillMd = (skill: RegistrySkill): string => {
  try {
    return renderSkillIndexContent({
      bodyMarkdown: skill.content ?? '',
      description: skill.description,
      name: skill.name,
    });
  } catch {
    return skill.content ?? '';
  }
};

const toRegistryDetail = (
  skill: RegistrySkill,
  options?: { includeContent?: boolean },
): SkillDetail => ({
  ...toRegistrySummary(skill),
  ...(options?.includeContent && { content: renderRegistrySkillMd(skill) }),
  frontmatter: { description: skill.description, name: skill.name },
});

const withDocumentStore = <T extends SkillSummary>(skill: T): T => ({
  ...skill,
  store: 'document',
});

/**
 * Managed skills of an agent across both stores.
 *
 * New skills are written to the skill registry (`agent_skills` owned by the
 * agent, versions in `agent_skill_versions`). Skills written earlier as
 * `skills/bundle` agent documents are not migrated: they stay readable and are
 * still updated and renamed in place through {@link SkillManagementDocumentService}.
 *
 * Targets resolve like the runtime loads skills: a registry id (non-UUID)
 * names a registry skill, a UUID names a legacy bundle or index document, and a
 * name prefers the registry skill over a legacy skill of the same name.
 *
 * Results keep the legacy `SkillDetail` shape so the skill-maintainer tool and
 * Agent Signal self-iteration consume both stores unchanged; for a registry
 * skill `bundle.agentDocumentId` / `documentId` carry the registry skill id.
 */
export class SkillManagementService {
  private agentDocumentModel: SourceDocumentModel;
  private legacy: LegacySkillService;
  private registry: RegistrySkillService;

  constructor(
    db: LobeChatDatabase,
    userId: string,
    workspaceId?: string,
    deps: SkillManagementServiceDeps = {},
  ) {
    this.agentDocumentModel =
      deps.agentDocumentModel ?? new AgentDocumentModel(db, userId, workspaceId);
    this.legacy = deps.legacyService ?? new SkillManagementDocumentService(db, userId, workspaceId);
    this.registry = deps.registryService ?? new SkillRegistryService(db, userId, workspaceId);
  }

  /**
   * Creates a new skill in the skill registry.
   *
   * With `sourceAgentDocumentId` (a hinted or user-picked agent document), the
   * skill is created from `bodyMarkdown` and the document leaves the tree, as
   * the legacy conversion did by turning it into the skill's `SKILL.md`: it is
   * marked converted (`metadata.agentSignal.convertedToSkillId`,
   * `hintIsSkill = false`) and moved to the recycle bin, where it can be
   * restored. If that fails after the skill exists, the error is logged and a
   * {@link SkillSourceDocumentRemovalError} is thrown instead of returning as
   * if the conversion had completed.
   */
  async createSkill(input: CreateSkillInput): Promise<SkillDetail> {
    const name = validateSkillName(input.name);

    // A legacy skill of the same name would be shadowed by the new registry
    // skill at runtime; treat it as taken, as the legacy writer did.
    if (await this.legacy.getSkill({ agentId: input.agentId, name })) {
      throw new Error('Skill already exists');
    }

    const source = input.sourceAgentDocumentId
      ? await this.findSourceDocument(input.agentId, input.sourceAgentDocumentId)
      : undefined;

    const origin = input.origin ?? { kind: 'system' as const };
    const note =
      input.note?.trim() ||
      (source ? `Converted from agent document ${input.sourceAgentDocumentId}` : '');

    // The programmatic writers (Agent Signal self-iteration and self-review) leave
    // no human behind: a skill without a reason and an update hook is one a later
    // run cannot revise, so both are required at the write, not just in the prompt.
    if (!note) throw new Error('A new skill needs a note: one line on why this version exists.');
    // A converted document keeps its own body: the section is required of skills
    // that are authored here, not of content written before they became skills.
    if (!source && origin.kind !== 'editor' && !hasSelfUpdateSection(input.bodyMarkdown))
      throw new Error(
        'The SKILL.md body must end with a "## Self-update" section: when the skill should change, where the change is recorded (learnings/LOG.md, seeded for you), which layer it lands in, and how it is verified.',
      );

    const skill = await this.registry.createAgentSkill({
      agentId: input.agentId,
      body: input.bodyMarkdown,
      description: input.description,
      files: withLearningLog(),
      name,
      note,
      origin,
      summary: input.summary?.trim() || undefined,
    });

    const detail: SkillDetail = {
      ...toRegistryDetail(skill, { includeContent: true }),
      ...(source ? { sourceDocumentId: source.documentId } : {}),
    };

    if (source) {
      const metadata = (source.metadata ?? {}) as Record<string, unknown>;
      const agentSignal = (metadata.agentSignal ?? {}) as Record<string, unknown>;

      try {
        await this.agentDocumentModel.updateDocumentIdentity(source.id, {
          metadata: {
            ...metadata,
            agentSignal: {
              ...agentSignal,
              convertedToSkillId: skill.id,
              hintIsSkill: false,
            },
          },
        });
        await this.agentDocumentModel.delete(source.id, `Converted to skill ${skill.id}`);
      } catch (error) {
        console.error(
          '[skill-management] created skill %s from document %s but could not remove the document:',
          skill.id,
          source.id,
          error,
        );
        throw new SkillSourceDocumentRemovalError(detail, source.id, error);
      }
    }

    return detail;
  }

  /** Lists registry and legacy skills by name; a legacy skill shadowed by a registry one is left out. */
  async listSkills(input: ListSkillsInput): Promise<SkillSummary[]> {
    const [registrySkills, legacySkills] = await Promise.all([
      this.registry.listAgentSkills(input.agentId).catch((error) => {
        if (isMissing(error)) return [];
        throw error;
      }),
      this.legacy.listSkills(input),
    ]);
    const registryNames = new Set(registrySkills.map((skill) => skill.name.toLowerCase()));

    return [
      ...registrySkills.map(toRegistrySummary),
      ...legacySkills
        .filter((skill) => !registryNames.has(skill.name.toLowerCase()))
        .map(withDocumentStore),
    ].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Reads one skill from either store. */
  async getSkill(input: GetSkillInput): Promise<SkillDetail | undefined> {
    const resolved = await this.resolve(input);
    if (!resolved) return undefined;

    return resolved.kind === 'registry'
      ? toRegistryDetail(resolved.skill, { includeContent: input.includeContent })
      : resolved.skill;
  }

  /** Current target snapshot for proposal compare-and-set checks, from either store. */
  async readSkillTargetSnapshot(input: {
    agentDocumentId: string;
    agentId: string;
  }): Promise<SkillTargetSnapshot | undefined> {
    if (isUuid(input.agentDocumentId)) return this.legacy.readSkillTargetSnapshot(input);

    const skill = await this.findRegistrySkill(input.agentId, { id: input.agentDocumentId });
    if (!skill) return undefined;

    return {
      agentDocumentId: skill.id,
      contentHash: `sha256:${sha256(renderRegistrySkillMd(skill))}`,
      documentId: skill.id,
      managed: true,
      targetTitle: skill.name,
      writable: true,
    };
  }

  /**
   * Replaces a skill's `SKILL.md` body: a registry skill publishes a new
   * version, a legacy skill is rewritten in place (with its document history).
   */
  async replaceSkillIndex(input: ReplaceSkillIndexInput): Promise<SkillDetail | undefined> {
    const resolved = await this.resolve(input);
    if (!resolved) return undefined;

    if (resolved.kind === 'document') {
      const result = await this.legacy.replaceSkillIndex({
        ...input,
        agentDocumentId: resolved.skill.bundle.agentDocumentId,
        name: undefined,
      });
      return result && withDocumentStore(result);
    }

    const skill = await this.registry.updateAgentSkill({
      agentId: input.agentId,
      baseVersion: resolved.skill.latestVersion ?? 0,
      body: input.bodyMarkdown,
      description: input.description,
      note: input.updateReason,
      origin: input.origin ?? { kind: 'system' },
      summary: input.summary?.trim() || undefined,
      target: { id: resolved.skill.id },
    });

    return toRegistryDetail(skill, { includeContent: true });
  }

  /**
   * Renames a legacy skill in place.
   *
   * Registry skills are not renamed: the name is the runtime identifier
   * (`agent-skills:<name>`) that activations and conversations refer to, and
   * the registry has no rename. A registry target throws `INVALID`.
   */
  async renameSkill(input: RenameSkillInput): Promise<SkillDetail | undefined> {
    const resolved = await this.resolve(input);
    if (!resolved) return undefined;

    if (resolved.kind === 'registry') {
      throw new SkillRegistryError(
        'INVALID',
        `Skill "${resolved.skill.name}" is in the skill registry, which does not support renaming; create a new skill under the new name instead.`,
      );
    }

    const result = await this.legacy.renameSkill({
      ...input,
      agentDocumentId: resolved.skill.bundle.agentDocumentId,
      name: undefined,
    });
    return result && withDocumentStore(result);
  }

  private async findRegistrySkill(
    agentId: string,
    target: { id?: string; name?: string },
  ): Promise<RegistrySkill | undefined> {
    try {
      return await this.registry.getAgentSkill(agentId, target);
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  /**
   * Resolves a target the way the runtime loads skills: registry id, then
   * legacy document id, then name (registry first).
   */
  private async resolve(input: GetSkillInput): Promise<ResolvedSkill | undefined> {
    const { agentDocumentId, agentId, name } = input;

    if (agentDocumentId && !isUuid(agentDocumentId)) {
      const skill = await this.findRegistrySkill(agentId, { id: agentDocumentId });
      if (skill) return { kind: 'registry', skill };
    }

    if (agentDocumentId && isUuid(agentDocumentId)) {
      const skill = await this.legacy.getSkill({
        agentDocumentId,
        agentId,
        includeContent: input.includeContent,
      });
      if (skill) return { kind: 'document', skill: withDocumentStore(skill) };
    }

    if (!name) return undefined;

    const registrySkill = await this.findRegistrySkill(agentId, { name: name.trim() });
    if (registrySkill) return { kind: 'registry', skill: registrySkill };

    const legacySkill = await this.legacy.getSkill({
      agentId,
      includeContent: input.includeContent,
      name,
    });
    return legacySkill ? { kind: 'document', skill: withDocumentStore(legacySkill) } : undefined;
  }

  private async findSourceDocument(agentId: string, sourceAgentDocumentId: string) {
    const source = isUuid(sourceAgentDocumentId)
      ? await this.agentDocumentModel.findById(sourceAgentDocumentId)
      : undefined;

    if (!source) throw new Error(`Source agent document not found: ${sourceAgentDocumentId}`);
    if (source.agentId !== agentId) {
      throw new Error(
        `Source agent document does not belong to agent ${agentId}: ${sourceAgentDocumentId}`,
      );
    }

    return source;
  }
}
