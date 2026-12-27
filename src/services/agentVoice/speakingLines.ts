import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  AGENT_SPEAKING_LINE_COUNT,
  AGENT_SPEAKING_LINES_PROMPT_VERSION,
  AGENT_SPEAKING_LINES_SCHEMA_NAME,
  type AgentSpeakingLinesChainParams,
  type AgentSpeakingLinesResult,
  chainAgentSpeakingLines,
} from '@lobechat/prompts';
import { RequestTrigger, SPEAKING_STYLE_MAX_LENGTH } from '@lobechat/types';

import { aiChatService } from '@/services/aiChat';
import { getUserStoreState } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';

/** A style made of more lines than this reads as a phrase book, and the agent recites it. */
export const SPEAKING_LINES_MAX_PICKED = 5;

/** Lines taken when nobody picks: enough to hear a voice, with room for the user to add one. */
const AUTO_PICKED = 4;

/** Keeps only what can be shown; models do not always honour the schema. */
export const toSpeakingLines = (
  result: Partial<AgentSpeakingLinesResult> | null | undefined,
): AgentSpeakingLinesResult => {
  const lines = (Array.isArray(result?.lines) ? result.lines : [])
    .filter((line) => typeof line === 'string')
    .map((line) => line.replaceAll(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean);
  if (lines.length === 0) throw new Error('No speaking lines came back');

  return {
    lines: [...new Set(lines)].slice(0, AGENT_SPEAKING_LINE_COUNT),
    typing: typeof result?.typing === 'string' ? result.typing.trim() : '',
  };
};

export const writeSpeakingLines = async (
  { agentId, ...params }: AgentSpeakingLinesChainParams & { agentId: string },
  controller: AbortController,
): Promise<AgentSpeakingLinesResult> => {
  const { model, provider } = systemAgentSelectors.agentMeta(getUserStoreState());
  const { messages, schema } = chainAgentSpeakingLines(params);
  const envelope = (await aiChatService.generateJSON(
    {
      messages,
      metadata: { trigger: RequestTrigger.AgentMeta },
      model,
      provider,
      schema,
      tracing: {
        agentId,
        promptVersion: AGENT_SPEAKING_LINES_PROMPT_VERSION,
        scenario: TRACING_SCENARIOS.AgentSpeakingLines,
        schemaName: AGENT_SPEAKING_LINES_SCHEMA_NAME,
      },
    },
    controller,
  )) as { data?: Partial<AgentSpeakingLinesResult> | null } | null;

  return toSpeakingLines(envelope?.data);
};

/** The style the agent reads: how it types, then the picked lines as samples. */
export const composeSpeakingStyle = ({
  heading,
  lines,
  typing,
}: AgentSpeakingLinesResult & { heading: string }): string =>
  [typing, [heading, ...lines].join('\n')].filter(Boolean).join('\n\n');

/** Whether one more line can be picked: neither too many of them nor too long a style. */
export const canPickLine = (
  line: string,
  { heading, lines, typing }: AgentSpeakingLinesResult & { heading: string },
): boolean =>
  lines.length < SPEAKING_LINES_MAX_PICKED &&
  composeSpeakingStyle({ heading, lines: [...lines, line], typing }).length <=
    SPEAKING_STYLE_MAX_LENGTH;

/** Takes the first lines that fit, for a voice set up without the user picking. */
export const autoPickLines = (result: AgentSpeakingLinesResult, heading: string): string[] => {
  const picked: string[] = [];
  for (const line of result.lines) {
    if (picked.length === AUTO_PICKED) break;
    if (canPickLine(line, { heading, lines: picked, typing: result.typing })) picked.push(line);
  }

  return picked;
};
