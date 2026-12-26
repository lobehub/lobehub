import {
  OPERATION_FEEDBACK_ASPECTS,
  OPERATION_FEEDBACK_EMOTIONS,
  OPERATION_FEEDBACK_REACTIONS,
} from '@lobechat/types';

import {
  AGENT_SIGNAL_ANALYZE_INTENT_FEEDBACK_SATISFACTION_SYSTEM_ROLE,
  type AgentSignalFeedbackSatisfactionPriorTurn,
  createAgentSignalAnalyzeIntentFeedbackSatisfactionPrompt,
} from '../../../prompts';

/**
 * Builds the prompt chain for Agent Signal feedback judging.
 *
 * Use when:
 * - A caller needs a reusable `{ system, user }` contract to read a user's reaction
 *
 * Expects:
 * - `message` is one normalized feedback message
 * - `priorTurn` is the judged assistant reply and its platform fault, when known
 * - `serializedContext` is the optional serialized execution context for the same feedback event
 *
 * Returns:
 * - A two-message chat payload for the feedback step
 */
export const AGENT_SIGNAL_FEEDBACK_SATISFACTION_PROMPT_VERSION = 'v3';

export const AGENT_SIGNAL_FEEDBACK_SATISFACTION_JSON_SCHEMA = {
  name: 'agent_signal_feedback_satisfaction',
  schema: {
    additionalProperties: false,
    properties: {
      also: { items: { enum: [...OPERATION_FEEDBACK_REACTIONS], type: 'string' }, type: 'array' },
      aspect: {
        anyOf: [{ enum: [...OPERATION_FEEDBACK_ASPECTS], type: 'string' }, { type: 'null' }],
      },
      confidence: { maximum: 1, minimum: 0, type: 'number' },
      emotion: { enum: [...OPERATION_FEEDBACK_EMOTIONS], type: 'string' },
      evidence: {
        items: {
          additionalProperties: false,
          properties: {
            cue: { type: 'string' },
            excerpt: { type: 'string' },
          },
          required: ['cue', 'excerpt'],
          type: 'object',
        },
        type: 'array',
      },
      reaction: { enum: [...OPERATION_FEEDBACK_REACTIONS], type: 'string' },
      reason: { type: 'string' },
    },
    required: ['also', 'aspect', 'confidence', 'emotion', 'evidence', 'reaction', 'reason'],
    type: 'object' as const,
  },
  strict: true,
};

export const chainAgentSignalAnalyzeIntentFeedbackSatisfaction = (input: {
  message: string;
  priorTurn?: AgentSignalFeedbackSatisfactionPriorTurn;
  serializedContext?: string;
}): { messages: Array<{ content: string; role: 'system' | 'user' }> } => {
  return {
    messages: [
      {
        content: AGENT_SIGNAL_ANALYZE_INTENT_FEEDBACK_SATISFACTION_SYSTEM_ROLE,
        role: 'system',
      },
      {
        content: createAgentSignalAnalyzeIntentFeedbackSatisfactionPrompt(input),
        role: 'user',
      },
    ],
  };
};
