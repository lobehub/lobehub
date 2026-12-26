import type { BuiltinSkill } from '@lobechat/types';

import { SkillCurationSkill } from './skill-curation';

/**
 * Builtin skills only a specific builtin agent may use, keyed by that agent's slug. They are
 * left out of `builtinSkills` (and every catalog, picker and share list built from it) and
 * offered to a run only when it executes under that agent; see the operation skill set and
 * skill activation on the server.
 */
export const agentScopedBuiltinSkills: Readonly<Record<string, readonly BuiltinSkill[]>> = {
  // `BUILTIN_AGENT_SLUGS.skillCurator` (`@lobechat/builtin-agents`).
  'skill-curator': [SkillCurationSkill],
};

/** Skills of {@link agentScopedBuiltinSkills} the agent with `slug` may use. */
export const getAgentScopedBuiltinSkills = (slug?: string | null): readonly BuiltinSkill[] =>
  (slug && agentScopedBuiltinSkills[slug]) || [];
