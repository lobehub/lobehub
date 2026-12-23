import { HETEROGENEOUS_AGENT_MODEL_IDS } from '@lobechat/const';
import { sql } from 'drizzle-orm';

import { agents } from '../schemas';

/** `runsExternalAgent` for a joined `agents` row. Never NULL. */
export const runsExternally = sql<boolean>`(
  coalesce(${agents.agencyConfig}->'heterogeneousProvider'->>'type', '') <> ''
  or coalesce(${agents.model}, '') in ${[...HETEROGENEOUS_AGENT_MODEL_IDS]}
)`;

/** A new topic of this agent is bound to the Go engine. */
export const bindsToGo = sql<boolean>`(
  coalesce(${agents.chatConfig}->>'newTopicHarness', '') = 'go-v1' and not ${runsExternally}
)`;
