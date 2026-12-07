import type {
  AgentSkillDetail,
  AgentSkillsRuntimeService,
  AgentSkillSummary,
  AgentSkillWriteResult,
} from '@lobechat/builtin-tool-agent-skills/executionRuntime';

import type { RegistrySkill } from '@/database/models/agentSkillRegistry';

import type { RegistrySkillDetail, SkillRegistryService } from './index';

const toSummary = (skill: RegistrySkill): AgentSkillSummary => ({
  description: skill.description,
  id: skill.id,
  name: skill.name,
  version: skill.latestVersion ?? 0,
});

const filePaths = (skill: RegistrySkill) => Object.keys(skill.resources ?? {}).sort();

const toWriteResult = (skill: RegistrySkill): AgentSkillWriteResult => ({
  ...toSummary(skill),
  files: filePaths(skill),
});

const toDetail = (skill: RegistrySkillDetail): AgentSkillDetail => ({
  ...toSummary(skill),
  body: skill.content ?? '',
  files: [...(skill.files ?? [])].sort((a, b) => a.path.localeCompare(b.path)),
  versions: (skill.versions ?? []).map((item) => ({
    createdAt: item.createdAt ? new Date(item.createdAt).toISOString() : undefined,
    note: item.note,
    version: item.version,
  })),
});

/**
 * The `lobe-agent-skills` tool's view of {@link SkillRegistryService}: the
 * agent's own skills, in the shapes the tool runtime reports. Shared by the
 * server runtime (agent gateway runs) and the tRPC route the browser executor
 * calls, so both paths read and write the registry the same way. Registry
 * errors (`SkillRegistryError`, with its `code`) pass through unchanged.
 */
export const createAgentSkillsToolService = (
  service: SkillRegistryService,
): AgentSkillsRuntimeService => ({
  createSkill: async ({ agentId, body, description, files, name, note, origin }) =>
    toWriteResult(
      await service.createAgentSkill({ agentId, body, description, files, name, note, origin }),
    ),
  getSkill: async ({ agentId, id, name }) =>
    toDetail(
      await service.getAgentSkill(
        agentId,
        { id, name },
        { includeFiles: true, includeVersions: true },
      ),
    ),
  listSkills: async ({ agentId }) => (await service.listAgentSkills(agentId)).map(toSummary),
  updateSkill: async ({ agentId, baseVersion, body, description, files, id, name, note, origin }) =>
    toWriteResult(
      await service.updateAgentSkill({
        agentId,
        baseVersion,
        body,
        description,
        files,
        note,
        origin,
        target: { id, name },
      }),
    ),
});
