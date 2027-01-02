import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  AGENT_COVER_PLACE_PROMPT_VERSION,
  AGENT_COVER_PLACE_SCHEMA_NAME,
  type AgentCoverPlaceChainParams,
  type AgentCoverPlaceResult,
  chainAgentCoverPlace,
  pickCoverPlace,
} from '@lobechat/prompts';
import { RequestTrigger } from '@lobechat/types';

import { aiChatService } from '@/services/aiChat';
import { getUserStoreState } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';

/**
 * What the cover of this agent shows, worked out from its character card. A cover is worth having
 * without one, so when nothing comes back it falls back to a place that fits anyone.
 */
export const writeCoverPlace = async (
  { agentId, ...params }: AgentCoverPlaceChainParams & { agentId: string },
  controller: AbortController,
): Promise<string> => {
  try {
    const { model, provider } = systemAgentSelectors.agentMeta(getUserStoreState());
    const { messages, schema } = chainAgentCoverPlace(params);
    const envelope = (await aiChatService.generateJSON(
      {
        messages,
        metadata: { trigger: RequestTrigger.AgentMeta },
        model,
        provider,
        schema,
        tracing: {
          agentId,
          promptVersion: AGENT_COVER_PLACE_PROMPT_VERSION,
          scenario: TRACING_SCENARIOS.AgentCoverPlace,
          schemaName: AGENT_COVER_PLACE_SCHEMA_NAME,
        },
      },
      controller,
    )) as { data?: Partial<AgentCoverPlaceResult> | null } | null;

    const written = envelope?.data?.places;
    const places = (Array.isArray(written) ? written : [])
      .filter((place): place is string => typeof place === 'string')
      .map((place) => place.trim())
      .filter(Boolean);
    if (places.length > 0) return places[Math.floor(Math.random() * places.length)];
  } catch (error) {
    controller.signal.throwIfAborted();
    console.error('Failed to choose what the cover shows:', error);
  }

  return pickCoverPlace();
};
