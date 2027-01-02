import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  AGENT_CHARACTER_CARD_PROMPT_VERSION,
  AGENT_CHARACTER_CARD_SCHEMA_NAME,
  type AgentCharacterCardChainParams,
  type AgentCharacterCardResult,
  chainAgentCharacterCard,
} from '@lobechat/prompts';
import type { AgentProfile } from '@lobechat/types';
import {
  AGENT_CHARACTER_NOTE_COUNT,
  AGENT_GENDERS,
  MBTI_TYPES,
  RequestTrigger,
  ZODIAC_SIGNS,
} from '@lobechat/types';

import { aiChatService } from '@/services/aiChat';
import { getUserStoreState } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';

import { addPersonaTraits } from './personaTraits';

/** Gender is left to the user: the model often cannot tell, so its absence is not incomplete. */
export const isCharacterTextIncomplete = (profile?: AgentProfile): boolean =>
  !profile?.catchphrase ||
  !profile.characterNotes?.some((note) => note.title && note.description) ||
  !profile.mbti ||
  !profile.personaTraits?.length ||
  !profile.zodiac;

const oneOf = <T extends string>(values: readonly T[], value: unknown): T | undefined =>
  values.find((item) => item === value);

/** Keeps only what the card can show; models do not always honour the schema. */
export const toCharacterCardText = (
  result: Partial<AgentCharacterCardResult> | null | undefined,
): Partial<AgentProfile> => {
  const notes = (Array.isArray(result?.notes) ? result.notes : [])
    .filter((note) => note?.title?.trim() && note.description?.trim())
    .slice(0, AGENT_CHARACTER_NOTE_COUNT)
    .map((note) => ({ description: note.description.trim(), title: note.title.trim() }));
  // The card draws its own quotation marks.
  const catchphrase = result?.catchphrase?.trim().replaceAll(/^["“”「『]+|["“”」』]+$/g, '');
  const traits = addPersonaTraits(
    [],
    (Array.isArray(result?.traits) ? result.traits : []).filter((item) => typeof item === 'string'),
  );
  if (!catchphrase || notes.length === 0) throw new Error('The character card came back empty');

  return {
    catchphrase,
    characterNotes: notes,
    gender: oneOf(AGENT_GENDERS, result?.gender),
    mbti: oneOf(MBTI_TYPES, result?.mbti),
    personaTraits: traits.length > 0 ? traits : undefined,
    zodiac: oneOf(ZODIAC_SIGNS, result?.zodiac),
  };
};

export const writeCharacterCardText = async (
  { agentId, ...params }: AgentCharacterCardChainParams & { agentId: string },
  controller: AbortController,
): Promise<Partial<AgentProfile>> => {
  const { model, provider } = systemAgentSelectors.agentMeta(getUserStoreState());
  const { messages, schema } = chainAgentCharacterCard(params);
  const envelope = (await aiChatService.generateJSON(
    {
      messages,
      metadata: { trigger: RequestTrigger.AgentMeta },
      model,
      provider,
      schema,
      tracing: {
        agentId,
        promptVersion: AGENT_CHARACTER_CARD_PROMPT_VERSION,
        scenario: TRACING_SCENARIOS.AgentCharacterCard,
        schemaName: AGENT_CHARACTER_CARD_SCHEMA_NAME,
      },
    },
    controller,
  )) as { data?: Partial<AgentCharacterCardResult> | null } | null;

  return toCharacterCardText(envelope?.data);
};
