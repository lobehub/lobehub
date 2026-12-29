import { AGENT_SIGNAL_SKILL_CURATOR_IDENTIFIER } from '../shared/identifiers';
import { createAgentSignalManifest } from '../shared/manifest';
import { SKILL_TOOL_APIS } from '../shared/schemas';
import { systemPrompt } from './systemRole';

/**
 * Skill-curator tool surface: the same skill-only reads + writes as skill-management, with
 * instructions written for curating a workflow into a skill rather than for same-turn
 * feedback. Hidden, server-executed builtin tool.
 */
export const agentSignalSkillCuratorManifest = createAgentSignalManifest({
  apis: [...SKILL_TOOL_APIS],
  description: "Read and write the curated agent's managed skills.",
  identifier: AGENT_SIGNAL_SKILL_CURATOR_IDENTIFIER,
  systemRole: systemPrompt,
  title: 'Skill Curator',
});
