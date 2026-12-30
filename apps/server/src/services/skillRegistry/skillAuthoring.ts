import type { SkillChangeType } from '@lobechat/builtin-tool-skills';
import {
  type AgentSkillDetail,
  type AgentSkillSummary,
  type AgentSkillWriteResult,
  type SkillAuthoringService,
  withLearningLog,
} from '@lobechat/builtin-tool-skills/executionRuntime';

import type { RegistrySkill } from '@/database/models/agentSkillRegistry';

import type { RegistrySkillDetail, SkillRegistryService } from './index';

/** Recent versions included when an agent reads a skill before editing it. */
const AUTHORING_VERSION_HISTORY_LIMIT = 20;

const toSummary = (skill: RegistrySkill): AgentSkillSummary => ({
  description: skill.description,
  id: skill.id,
  name: skill.name,
  version: skill.latestVersion ?? 0,
});

const filePaths = (skill: RegistrySkill) => Object.keys(skill.resources ?? {}).sort();

/** Carries the change type into the version note — the history the next run reads. */
const withChangeType = (changeType?: SkillChangeType, note?: string) => {
  if (!changeType) return note;
  return note ? `${changeType}: ${note}` : changeType;
};

const toWriteResult = (skill: RegistrySkill): AgentSkillWriteResult => ({
  ...toSummary(skill),
  files: filePaths(skill),
});

const withUrl = async (
  service: SkillRegistryService,
  skill: RegistrySkill,
): Promise<AgentSkillWriteResult> => {
  const url = await service.buildSkillPageUrl(skill.id);
  return { ...toWriteResult(skill), ...(url ? { url } : {}) };
};

const toDetail = (skill: RegistrySkillDetail): AgentSkillDetail => ({
  ...toSummary(skill),
  body: skill.content ?? '',
  files: [...(skill.files ?? [])].sort((a, b) => a.path.localeCompare(b.path)),
  versions: (skill.versions ?? []).map((item) => ({
    createdAt: item.createdAt ? new Date(item.createdAt).toISOString() : undefined,
    note: item.note,
    summary: item.summary,
    version: item.version,
  })),
});

/**
 * The skills tool's authoring view of {@link SkillRegistryService}: the
 * agent's own skills, in the shapes the tool runtime reports. Shared by the
 * server runtime (agent gateway runs) and the tRPC route the browser executor
 * calls, so both paths read and write the registry the same way. Registry
 * errors (`SkillRegistryError`, with its `code`) pass through unchanged.
 */
export const createSkillAuthoringService = (
  service: SkillRegistryService,
): SkillAuthoringService => ({
  createSkill: async ({ agentId, body, description, files, name, note, origin, summary }) =>
    withUrl(
      service,
      await service.createAgentSkill({
        agentId,
        body,
        description,
        files: withLearningLog(files),
        name,
        note,
        origin,
        summary,
      }),
    ),
  getSkill: async ({ agentId, id, name }) =>
    toDetail(
      await service.getAgentSkill(
        agentId,
        { id, name },
        {
          includeFiles: true,
          includeVersions: true,
          versionLimit: AUTHORING_VERSION_HISTORY_LIMIT,
        },
      ),
    ),
  listSkills: async ({ agentId }) => (await service.listAgentSkills(agentId)).map(toSummary),
  updateSkill: async ({
    agentId,
    baseVersion,
    body,
    changeType,
    description,
    files,
    id,
    name,
    note,
    origin,
    summary,
  }) =>
    withUrl(
      service,
      await service.updateAgentSkill({
        agentId,
        baseVersion,
        body,
        description,
        files,
        note: withChangeType(changeType, note),
        origin,
        summary,
        target: { id, name },
      }),
    ),
});
