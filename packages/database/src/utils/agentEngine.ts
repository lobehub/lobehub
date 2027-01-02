import { HETEROGENEOUS_AGENT_MODEL_IDS, runsExternalAgent } from '@lobechat/const';
import { type HarnessRollout, rolloutChange, rolloutDraw } from '@lobechat/const/harness';
import type { LobeAgentChatConfig } from '@lobechat/types';
import { type SQL, sql } from 'drizzle-orm';

import { agents } from '../schemas';

// The database package also runs in migrations, tests and self-hosted builds without the Go engine.
// The server says whether its deployment has one, see `modules/GoAgentRuntime/configuration`.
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

/** What an agent says about engines. `setHarnessMode` of `AgentModel` alone writes these. */
const harnessFields = [
  'allTopicsHarnessChange',
  'harnessForAllTopics',
  'newTopicHarness',
  'newTopicHarnessChange',
] as const;

/** The engine of an agent is chosen for that agent. A copy of it starts without the choice. */
export const withoutHarness = <T>(chatConfig: T): T => {
  if (!chatConfig || typeof chatConfig !== 'object') return chatConfig;
  if (!harnessFields.some((field) => field in chatConfig)) return chatConfig;
  const rest = { ...chatConfig } as Record<string, unknown>;
  for (const field of harnessFields) delete rest[field];
  return rest as T;
};

/**
 * The value to store when a config is written back: the engine chosen for the agent stays as
 * it is in the row, whatever the writer read or was sent. Only `setHarnessMode` changes it.
 */
export const keepStoredHarness = <T>(chatConfig: T): SQL<T> => {
  const kept = sql`jsonb_strip_nulls(jsonb_build_object(${sql.join(
    harnessFields.map(
      (field) => sql`${sql.raw(`'${field}'`)}, ${agents.chatConfig}->${sql.raw(`'${field}'`)}`,
    ),
    sql`, `,
  )}))`;
  return chatConfig
    ? sql<T>`${JSON.stringify(withoutHarness(chatConfig))}::jsonb || ${kept}`
    : // Clearing the config leaves NULL, unless an engine was chosen.
      sql<T>`nullif(${kept}, '{}'::jsonb)`;
};

/** `opensOnGo` for a joined `agents` row, in a process that serves the Go engine. */
export const bindsToGo = sql<boolean>`(
  coalesce(${agents.chatConfig}->>'newTopicHarness', '') = 'go-v1' and not ${runsExternally}
)`;

/**
 * Whether a new topic of a joined `agents` row takes part in the rollout of the Go engine: nobody
 * chose an engine for the agent, and that engine can run it. Never NULL.
 */
export const takesPartInRollout = sql<boolean>`(
  ${agents.id} is not null
  and not coalesce(jsonb_exists_any(${agents.chatConfig},
    array['allTopicsHarnessChange', 'newTopicHarness', 'newTopicHarnessChange']), false)
  and not ${runsExternally}
  and not (
    coalesce(${agents.agencyConfig}->>'enableGraphMode', ${agents.chatConfig}->>'enableGraphMode', '') = 'true'
    and coalesce(${agents.agencyConfig}->>'graph', ${agents.chatConfig}->>'graph', '') <> ''
  )
)`;

/**
 * What a new topic may do about engines when it is created: `false` leaves it on the previous one,
 * `true` lets it take the engine its agent is set to. The shares of the rollout also bring topics of
 * agents that nobody chose for.
 */
export type FollowAgentEngine = boolean | HarnessRollout;

/** What the rollout records in a new topic, when this one is drawn. */
export const newTopicRollout = (follow: FollowAgentEngine | undefined, topicId: string) =>
  typeof follow === 'object' && rolloutDraw(topicId) < follow['new-topics']
    ? { harness: 'go-v1' as const, harnessUpgrade: rolloutChange('new-topics') }
    : undefined;
