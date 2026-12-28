import { HETEROGENEOUS_AGENT_MODEL_IDS } from '@lobechat/const';
import { type SQL, sql } from 'drizzle-orm';

import { agents } from '../schemas';

/** `runsExternalAgent` for a joined `agents` row. Never NULL. */
export const runsExternally = sql<boolean>`(
  coalesce(${agents.agencyConfig}->'heterogeneousProvider'->>'type', '') <> ''
  or coalesce(${agents.model}, '') in ${[...HETEROGENEOUS_AGENT_MODEL_IDS]}
)`;

/** The engine of an agent is chosen for that agent. A copy of it starts without the choice. */
export const withoutHarness = <T>(chatConfig: T): T => {
  if (!chatConfig || typeof chatConfig !== 'object') return chatConfig;
  if (!('newTopicHarness' in chatConfig) && !('newTopicHarnessChange' in chatConfig))
    return chatConfig;
  const rest = { ...chatConfig } as Record<string, unknown>;
  delete rest.newTopicHarness;
  delete rest.newTopicHarnessChange;
  return rest as T;
};

/**
 * The value to store when a config is written back: the engine chosen for the agent stays as
 * it is in the row, whatever the writer read or was sent. Only `setNewTopicHarness` changes it.
 */
export const keepStoredHarness = <T>(chatConfig: T): SQL<T> => {
  const kept = sql`jsonb_strip_nulls(jsonb_build_object('newTopicHarness', ${agents.chatConfig}->'newTopicHarness', 'newTopicHarnessChange', ${agents.chatConfig}->'newTopicHarnessChange'))`;
  return chatConfig
    ? sql<T>`${JSON.stringify(withoutHarness(chatConfig))}::jsonb || ${kept}`
    : // Clearing the config leaves NULL, unless an engine was chosen.
      sql<T>`nullif(${kept}, '{}'::jsonb)`;
};

/** A new topic of this agent is bound to the Go engine, if its creator can run it there. */
export const bindsToGo = sql<boolean>`(
  coalesce(${agents.chatConfig}->>'newTopicHarness', '') = 'go-v1' and not ${runsExternally}
)`;
