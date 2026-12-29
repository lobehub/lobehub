import type { BuiltinSkillManifest } from '@lobechat/types';

export const SkillCurationIdentifier = 'skill-curation';

/** Agent-scoped: only the Skill Curator gets it (`agentScopedBuiltinSkills`). */
export const SkillCurationManifest: BuiltinSkillManifest = {
  description:
    'Distill a workflow from conversation transcripts into one reusable skill: read the runs in full with `lh topic view`, separate the stable procedure from per-run values, and write a SKILL.md body an agent can follow next time. ACTIVATE when asked to turn what an agent did in one or more conversations (`tpc_…`) into a skill.',
  identifier: SkillCurationIdentifier,
  name: 'skill-curation',
  source: 'builtin',
  title: 'Skill curation',
};
