import { HETEROGENEOUS_AGENT_MODEL_IDS, runsExternalAgent } from '@lobechat/const';
import type { LobeAgentChatConfig } from '@lobechat/types';
import { sql } from 'drizzle-orm';

import { agents } from '../schemas';

// The database package also runs in migrations, tests and self-hosted builds without the Go engine.
// The server says whether its deployment has one, see `modules/AgentLoop/configuration`.
let served: (() => boolean) | undefined;
export const registerGoEngine = (isServed?: () => boolean) => {
  served = isServed;
};

/** Whether this process has a Go engine to give a new conversation to. */
export const servesGo = () => !!served?.();

/**
 * Whether the previous engine runs the topics of the Go engine as well, because the server says it
 * has no other. A process nobody told keeps its hands off them.
 */
export const lacksGo = () => !!served && !served();

/**
 * Whether a new topic of this agent belongs to the Go engine. Without a deployment the preference
 * says nothing, wherever it came from: every new topic is one of the previous engine.
 */
export const opensOnGo = (
  agent?: Parameters<typeof runsExternalAgent>[0] & { chatConfig?: LobeAgentChatConfig | null },
) => servesGo() && agent?.chatConfig?.newTopicHarness === 'go-v1' && !runsExternalAgent(agent);

/** `runsExternalAgent` for a joined `agents` row. Never NULL. */
export const runsExternally = sql<boolean>`(
  coalesce(${agents.agencyConfig}->'heterogeneousProvider'->>'type', '') <> ''
  or coalesce(${agents.model}, '') in ${[...HETEROGENEOUS_AGENT_MODEL_IDS]}
)`;

/** `opensOnGo` for a joined `agents` row, in a process that serves the Go engine. */
export const bindsToGo = sql<boolean>`(
  coalesce(${agents.chatConfig}->>'newTopicHarness', '') = 'go-v1' and not ${runsExternally}
)`;
