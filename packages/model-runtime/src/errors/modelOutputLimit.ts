import { AgentRuntimeErrorType } from '@lobechat/types';

import { type ModelEmptyCompletionDiagnostics, ModelEmptyError } from './modelEmptyCompletion';

/**
 * Terminal finish reasons that mean the output-token limit stopped the turn.
 * - `max_tokens`: Anthropic, Google Gemini (`MAX_TOKENS`)
 * - `length`: OpenAI-compatible providers, and the Responses API after normalization
 */
const OUTPUT_LIMIT_FINISH_REASONS = new Set(['length', 'max_tokens']);

/**
 * Whether the output limit ended the turn before it produced any answer, which
 * in practice means thinking used up the whole limit. Reasoning and grounding
 * are deliberately not looked at: neither is an answer, and a provider that
 * hides its thinking would otherwise look like one that returned nothing.
 */
export const isOutputLimitReachedWithoutAnswer = ({
  content,
  finishReason,
  imageCount,
  toolCallCount,
}: {
  content: string;
  finishReason?: string | null;
  imageCount: number;
  toolCallCount: number;
}): boolean =>
  !!finishReason &&
  OUTPUT_LIMIT_FINISH_REASONS.has(finishReason.toLowerCase()) &&
  content.trim().length === 0 &&
  imageCount === 0 &&
  toolCallCount === 0;

/**
 * Thrown when {@link isOutputLimitReachedWithoutAnswer} holds. The same request
 * is likely to use up the same limit again at full price, so it is neither
 * retried nor sent to another channel.
 *
 * Extends {@link ModelEmptyError} so handlers that only care that the turn has
 * no answer (error formatting, failure recording) need no extra branch.
 */
export class ModelOutputLimitError extends ModelEmptyError {
  override readonly errorType = AgentRuntimeErrorType.ModelOutputLimitReached;

  constructor(
    message = 'The model used up its output limit before writing an answer.',
    diagnostics?: ModelEmptyCompletionDiagnostics,
  ) {
    super(message, diagnostics);
    this.name = 'ModelOutputLimitError';
  }
}
