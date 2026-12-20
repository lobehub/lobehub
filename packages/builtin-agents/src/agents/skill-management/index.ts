import { DEFAULT_PROVIDER } from '@lobechat/business-const';
import { DEFAULT_MODEL } from '@lobechat/const';

import type { BuiltinAgentDefinition } from '../../types';
import { BUILTIN_AGENT_SLUGS } from '../../types';

/** The cloud sandbox's runCommand runs the `lh` CLI the run reads its sources with. */
const CLOUD_SANDBOX_IDENTIFIER = 'lobe-cloud-sandbox';
/** The builtin `lobehub` skill teaches `lh topic view`. */
const LOBEHUB_SKILL_IDENTIFIER = 'lobehub';

/**
 * Skill-Management Agent — turns a workflow into one managed skill: after
 * feedback routed to the skill domain, or when the user clicks "Save as skill"
 * at the end of a conversation. It reads the source conversations in full with
 * `lh topic view`, inspects existing managed skills, and applies one safe skill
 * create/refine, or does nothing.
 *
 * Tools: the skill-only resource subset (`agent-signal-skill-management`:
 * skill reads + createSkillIfAbsent / replaceSkillContentCAS), the cloud
 * sandbox for running `lh`, and the `lobehub` skill. Custom tool mode keeps the
 * toolset to exactly these.
 *
 * Model: DeepSeek flash (`DEFAULT_MODEL`), cheap enough to read a run with
 * hundreds of tool calls in full. The run passes it explicitly as well, since
 * an agent row created earlier keeps the model it was created with.
 */
export const SKILL_MANAGEMENT: BuiltinAgentDefinition = {
  persist: {
    model: DEFAULT_MODEL,
    provider: DEFAULT_PROVIDER,
  },
  runtime: {
    // `lh` needs a place to run: the cloud sandbox, in agent mode.
    agencyConfig: { executionTarget: 'sandbox' },
    chatConfig: { enableAgentMode: true, searchMode: 'off', toolMode: 'custom' },
    plugins: ['agent-signal-skill-management', CLOUD_SANDBOX_IDENTIFIER, LOBEHUB_SKILL_IDENTIFIER],
    systemRole:
      'You are the skill-management agent. Read the source conversations in full with `lh topic view`, inspect existing managed skills, and turn the workflow into exactly one durable skill create/refine, or do nothing. Be concise and evidence-driven.',
  },
  slug: BUILTIN_AGENT_SLUGS.skillManagement,
};
