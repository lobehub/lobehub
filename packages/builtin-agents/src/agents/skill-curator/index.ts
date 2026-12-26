import { DEFAULT_PROVIDER } from '@lobechat/business-const';
import { DEFAULT_MODEL } from '@lobechat/const';

import type { BuiltinAgentDefinition } from '../../types';
import { BUILTIN_AGENT_SLUGS } from '../../types';
import { systemRole } from './systemRole';

/** Skill read/write tools of the curated agent (`@lobechat/builtin-tool-agent-signal`). */
const SKILL_CURATOR_TOOL_IDENTIFIER = 'agent-signal-skill-curator';
/** The cloud sandbox's runCommand runs `lh topic view`. */
const CLOUD_SANDBOX_IDENTIFIER = 'lobe-cloud-sandbox';
/** Teaches the `lh` CLI. */
const LOBEHUB_SKILL_IDENTIFIER = 'lobehub';
/** How to distill transcripts into a skill (`@lobechat/builtin-skills`). */
const SKILL_CURATION_SKILL_IDENTIFIER = 'skill-curation';

/**
 * Skill Curator — self-evolution's agent for turning a workflow an agent keeps repeating
 * into one managed skill. Runs when the user clicks "Save as skill" at the end of a
 * conversation (visibly, in a thread they watch) and for deferred skill synthesis behind
 * Labs. Separate from `skill-management`, which handles same-turn skill feedback with an
 * embedded transcript.
 *
 * - Prompt: its own (`systemRole`), plus the `skill-curation` skill for the method.
 * - Tools: `agent-signal-skill-curator` (the curated agent's skill reads/writes), the cloud
 *   sandbox to run `lh`, and the `lobehub` skill. Custom tool mode keeps it to exactly these.
 * - Model: DeepSeek flash (`DEFAULT_MODEL`), cheap enough to read hundreds of tool calls.
 */
export const SKILL_CURATOR: BuiltinAgentDefinition = {
  persist: {
    model: DEFAULT_MODEL,
    provider: DEFAULT_PROVIDER,
  },
  runtime: {
    // `lh` needs a place to run: the cloud sandbox, in agent mode.
    agencyConfig: { executionTarget: 'sandbox' },
    chatConfig: { enableAgentMode: true, searchMode: 'off', toolMode: 'custom' },
    plugins: [
      SKILL_CURATOR_TOOL_IDENTIFIER,
      CLOUD_SANDBOX_IDENTIFIER,
      LOBEHUB_SKILL_IDENTIFIER,
      SKILL_CURATION_SKILL_IDENTIFIER,
    ],
    systemRole,
  },
  slug: BUILTIN_AGENT_SLUGS.skillCurator,
};
