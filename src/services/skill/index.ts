import type {
  BuiltinSkillManifest,
  CreateSkillInput,
  GitHubSkillBatchInput,
  GitHubSkillDiscovery,
  GitHubSkillOutcome,
  ImportGitHubInput,
  ImportUrlInput,
  ImportZipInput,
  SkillImportResult,
  SkillItem,
  SkillListItem,
  SkillResourceContent,
  SkillResourceTreeNode,
  SkillSource,
  SkillVisibility,
  UpdateSkillInput,
} from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';
import { readSkillMarkdownTitle } from '@/utils/skillMarkdown';

export interface SkillLocation {
  /** The agent whose own skill it is; a library skill has none. */
  agentId?: string;
  description?: string | null;
  id: string;
  name: string;
  title?: string;
}

class AgentSkillService {
  // ===== Create =====

  async createSkill(params: CreateSkillInput): Promise<SkillItem | undefined> {
    return lambdaClient.agentSkills.create.mutate(params);
  }

  // ===== Import =====

  checkGitHubUpdates() {
    return lambdaClient.agentSkills.checkGitHubUpdates.query();
  }

  applyGitHubUpdate(input: {
    id: string;
    revision: string;
    commit: string;
    overwriteLocal?: boolean;
  }) {
    return lambdaClient.agentSkills.applyGitHubUpdate.mutate(input);
  }

  trackLegacyGitHubSkill(input: { id: string; revision: string; ref: string }) {
    return lambdaClient.agentSkills.trackLegacyGitHubSkill.mutate(input);
  }

  discoverGitHubSkills(gitUrl: string): Promise<GitHubSkillDiscovery> {
    return lambdaClient.agentSkills.discoverGitHubSkills.mutate({ gitUrl });
  }

  importGitHubSkills(input: GitHubSkillBatchInput): Promise<GitHubSkillOutcome[]> {
    return lambdaClient.agentSkills.importGitHubSkills.mutate(input);
  }

  async importFromGitHub(params: ImportGitHubInput): Promise<SkillImportResult | undefined> {
    return lambdaClient.agentSkills.importFromGitHub.mutate(params);
  }

  async importFromUrl(params: ImportUrlInput): Promise<SkillImportResult | undefined> {
    return lambdaClient.agentSkills.importFromUrl.mutate(params);
  }

  async importFromZip(params: ImportZipInput): Promise<SkillImportResult | undefined> {
    return lambdaClient.agentSkills.importFromZip.mutate(params);
  }

  async importFromMarket(identifier: string): Promise<SkillImportResult | undefined> {
    return lambdaClient.agentSkills.importFromMarket.mutate({ identifier });
  }

  /** Skills the server provides on top of the bundled ones, without their content. */
  async listProvided(): Promise<BuiltinSkillManifest[]> {
    return lambdaClient.agentSkills.listProvided.query();
  }

  /**
   * Make sure the Market skills an agent references are installed in the active
   * scope. Per-identifier outcomes; a failed one never throws.
   */
  async ensureFromMarket(identifiers: string[]) {
    return lambdaClient.agentSkills.ensureFromMarket.mutate({ identifiers });
  }

  // ===== Query =====

  async getById(id: string): Promise<SkillItem | undefined> {
    return lambdaClient.agentSkills.getById.query({ id });
  }

  async getZipUrl(
    id: string,
  ): Promise<{ name: string; url: string | null; zipHash?: string | null }> {
    return lambdaClient.agentSkills.getByIdWithZipUrl.query({ id });
  }

  async getByIdentifier(identifier: string): Promise<SkillItem | undefined> {
    return lambdaClient.agentSkills.getByIdentifier.query({ identifier });
  }

  async getByName(name: string): Promise<SkillItem | undefined> {
    return lambdaClient.agentSkills.getByName.query({ name });
  }

  async list(source?: SkillSource): Promise<{ data: SkillListItem[]; total: number }> {
    return lambdaClient.agentSkills.list.query(source ? { source } : undefined);
  }

  async search(query: string): Promise<{ data: SkillListItem[]; total: number }> {
    return lambdaClient.agentSkills.search.query({ query });
  }

  /** The versions a library skill keeps, newest first. */
  async listVersions(id: string) {
    return lambdaClient.agentSkills.listVersions.query({ id });
  }

  // ===== Resources =====

  async listResources(id: string, includeContent?: boolean): Promise<SkillResourceTreeNode[]> {
    return lambdaClient.agentSkills.listResources.query({ id, includeContent });
  }

  async readResource(id: string, path: string): Promise<SkillResourceContent> {
    return lambdaClient.agentSkills.readResource.query({ id, path });
  }

  // ===== Agent-owned skills =====

  /** The skills one agent owns (outside the library), metadata only. */
  listAgentOwned(agentId: string) {
    return lambdaClient.agentSkills.listAgentOwned.query({ agentId });
  }

  /** Every agent-owned skill the user can see, across agents, with its owning agent. */
  listAllAgentOwned() {
    return lambdaClient.agentSkills.listAllAgentOwned.query();
  }

  /** Which agent owns a skill; rejects with NOT_FOUND for one in the library. */
  locateAgentOwned(id: string) {
    return lambdaClient.agentSkills.locateAgentOwned.query({ id });
  }

  /**
   * Where a skill lives, for a link that carries only its id (`/skills/:id`): in
   * the library, or with one agent. The library goes first because it answers a
   * miss with nothing, while the owner lookup rejects.
   */
  async locate(id: string): Promise<SkillLocation> {
    const skill = await this.getById(id);
    if (!skill) return this.locateAgentOwned(id);

    return {
      description: skill.description,
      id: skill.id,
      name: skill.name,
      title: readSkillMarkdownTitle(skill.content),
    };
  }

  /** One of an agent's own skills, with its `SKILL.md`, files and versions. */
  getAgentOwned(params: { agentId: string; id: string }) {
    return lambdaClient.agentSkills.getAgentOwned.query(params);
  }

  /** Deletes one of an agent's own skills, with its version history. */
  deleteAgentOwned(params: { agentId: string; id: string }) {
    return lambdaClient.agentSkills.deleteAgentOwned.mutate(params);
  }

  /** What keeps a library skill from becoming one agent's own; null when nothing does. */
  checkMoveToAgentOwned(params: { agentId: string; id: string }) {
    return lambdaClient.agentSkills.checkMoveToAgentOwned.query(params);
  }

  /** Makes a library skill one agent's own; it leaves the library. */
  moveToAgentOwned(params: { agentId: string; id: string }) {
    return lambdaClient.agentSkills.moveToAgentOwned.mutate(params);
  }

  /** Moves an agent's own skill into the library; the agent keeps it turned on. */
  promoteAgentOwned(params: { agentId: string; id: string; visibility: SkillVisibility }) {
    return lambdaClient.agentSkills.promoteAgentOwned.mutate(params);
  }

  // ===== Update =====

  async updateSkill(params: UpdateSkillInput): Promise<SkillItem> {
    return lambdaClient.agentSkills.update.mutate({
      content: params.content,
      id: params.id,
      manifest: params.manifest,
    });
  }

  // ===== Delete =====

  // Server keeps delete idempotent: a missing row resolves to undefined.
  async deleteSkill(id: string): Promise<{ success: boolean } | undefined> {
    return lambdaClient.agentSkills.delete.mutate({ id });
  }
}

export type EnsureMarketSkillResult = Awaited<
  ReturnType<AgentSkillService['ensureFromMarket']>
>[number];

export type AgentOwnedSkillListItem = Awaited<
  ReturnType<AgentSkillService['listAgentOwned']>
>[number];

export type AgentOwnedSkillWithAgent = Awaited<
  ReturnType<AgentSkillService['listAllAgentOwned']>
>[number];

export type AgentOwnedSkillDetail = Awaited<ReturnType<AgentSkillService['getAgentOwned']>>;

/** One saved version of a skill, the library's or an agent's own. */
export type SkillVersion = Awaited<ReturnType<AgentSkillService['listVersions']>>[number];

export const agentSkillService = new AgentSkillService();
