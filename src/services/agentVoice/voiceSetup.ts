import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  AGENT_VOICE_SETUP_PROMPT_VERSION,
  AGENT_VOICE_SETUP_QUESTION_COUNT,
  AGENT_VOICE_SETUP_SCHEMA_NAME,
  type AgentVoiceSetupChainParams,
  type AgentVoiceSetupResult,
  chainAgentVoiceSetup,
} from '@lobechat/prompts';
import {
  type LobeAgentConfig,
  RequestTrigger,
  WORKING_STATUS_TEXT_MAX_LENGTH,
} from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import type { PartialDeep } from 'type-fest';

import { aiChatService } from '@/services/aiChat';
import { getUserStoreState } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';

/** Everything the picked lines set, as it stands in the fields. */
export interface VoiceFields {
  openingMessage: string;
  openingQuestions: string[];
  speakingStyle: string;
  workingStatusText: string;
}

const toText = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Keeps only what the fields accept; models do not always honour the schema. */
export const toVoiceSetup = (
  result: Partial<AgentVoiceSetupResult> | null | undefined,
): AgentVoiceSetupResult => {
  const openingMessage = toText(result?.openingMessage);
  if (!openingMessage) throw new Error('No opening came back');

  const questions = (Array.isArray(result?.openingQuestions) ? result.openingQuestions : [])
    .map((question) => toText(question).replace(/[.。]$/, ''))
    .filter(Boolean);
  const workingStatus = toText(result?.workingStatus);

  return {
    openingMessage,
    openingQuestions: [...new Set(questions)].slice(0, AGENT_VOICE_SETUP_QUESTION_COUNT),
    // Cut in the middle of a word it reads as a mistake; the one in place is better.
    workingStatus: workingStatus.length > WORKING_STATUS_TEXT_MAX_LENGTH ? '' : workingStatus,
  };
};

export const writeVoiceSetup = async (
  { agentId, ...params }: AgentVoiceSetupChainParams & { agentId: string },
  controller: AbortController,
): Promise<AgentVoiceSetupResult> => {
  const { model, provider } = systemAgentSelectors.agentMeta(getUserStoreState());
  const { messages, schema } = chainAgentVoiceSetup(params);
  const envelope = (await aiChatService.generateJSON(
    {
      messages,
      metadata: { trigger: RequestTrigger.AgentMeta },
      model,
      provider,
      schema,
      tracing: {
        agentId,
        promptVersion: AGENT_VOICE_SETUP_PROMPT_VERSION,
        scenario: TRACING_SCENARIOS.AgentVoiceSetup,
        schemaName: AGENT_VOICE_SETUP_SCHEMA_NAME,
      },
    },
    controller,
  )) as { data?: Partial<AgentVoiceSetupResult> | null } | null;

  return toVoiceSetup(envelope?.data);
};

interface VoicePatchParams {
  /** The fields when the writing began. */
  before: VoiceFields;
  /**
   * The fields now; what the user typed in the meantime is theirs. After a save that failed they
   * may already show the setup, which still has to be saved.
   */
  now: VoiceFields;
  setup: AgentVoiceSetupResult;
  /** Off for the agent that opens no conversation of its own. */
  withOpening: boolean;
}

/**
 * What to save of a setup. The message is put in the new voice each time; questions are the user's
 * words, not the agent's, so the ones already there stay.
 */
export const composeVoicePatch = ({
  before,
  now,
  setup,
  withOpening,
}: VoicePatchParams): PartialDeep<LobeAgentConfig> => ({
  ...(setup.workingStatus &&
  [before.workingStatusText, setup.workingStatus].includes(now.workingStatusText)
    ? { chatConfig: { workingStatusText: setup.workingStatus } }
    : {}),
  ...(withOpening && [before.openingMessage, setup.openingMessage].includes(now.openingMessage)
    ? { openingMessage: setup.openingMessage }
    : {}),
  ...(withOpening &&
  setup.openingQuestions.length > 0 &&
  (now.openingQuestions.length === 0 || isEqual(now.openingQuestions, setup.openingQuestions))
    ? { openingQuestions: setup.openingQuestions }
    : {}),
});

/** Whether a setup would find an empty field to fill. */
export const lacksVoiceSetup = (now: VoiceFields, withOpening: boolean): boolean =>
  !now.workingStatusText ||
  (withOpening && (!now.openingMessage || now.openingQuestions.length === 0));

/** What to save when nobody asked to replace anything: only the fields that are still empty. */
export const composeMissingVoice = ({
  now,
  setup,
  withOpening,
}: Omit<VoicePatchParams, 'before'>): PartialDeep<LobeAgentConfig> => ({
  ...(setup.workingStatus && !now.workingStatusText
    ? { chatConfig: { workingStatusText: setup.workingStatus } }
    : {}),
  ...(withOpening && !now.openingMessage ? { openingMessage: setup.openingMessage } : {}),
  ...(withOpening && setup.openingQuestions.length > 0 && now.openingQuestions.length === 0
    ? { openingQuestions: setup.openingQuestions }
    : {}),
});

/** Puts every field back in one save: two at once for the same agent cancel each other. */
export const composeVoiceRestore = (
  { openingMessage, openingQuestions, speakingStyle, workingStatusText }: VoiceFields,
  withOpening: boolean,
): PartialDeep<LobeAgentConfig> => ({
  chatConfig: { speakingStyle, workingStatusText },
  ...(withOpening ? { openingMessage, openingQuestions } : {}),
});
