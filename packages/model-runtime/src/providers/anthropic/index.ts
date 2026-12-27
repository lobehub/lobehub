import { ModelProvider } from 'model-bank';

import {
  buildDefaultAnthropicPayload,
  createAnthropicCompatibleParams,
  createAnthropicCompatibleRuntime,
  DEFAULT_ANTHROPIC_BASE_URL,
  resolveAnthropicPricingOptions,
} from '../../core/anthropicCompatible';
import { withLongStepCacheTTL } from '../../core/protocols/anthropicMessages/longStepCacheTTL';
import type { ChatStreamPayload } from '../../types';
import { normalizeClaudeThinkingHistoryMessages } from './claudeThinkingHistory';
import { resolveAnthropicEffort } from './modelId';

const buildAnthropicPayload = async (
  payload: ChatStreamPayload,
  options?: { baseURL?: string | null },
) => {
  const body = await buildDefaultAnthropicPayload({
    ...payload,
    effort: resolveAnthropicEffort(payload.model, payload.effort, payload.reasoning_effort),
    messages: normalizeClaudeThinkingHistoryMessages(payload.messages),
  });

  // A custom endpoint may reject `ttl` or ignore it, so only Anthropic's own API gets it.
  return options?.baseURL === DEFAULT_ANTHROPIC_BASE_URL
    ? withLongStepCacheTTL(body, payload.contextCachingTTL)
    : body;
};

export const params = createAnthropicCompatibleParams({
  chatCompletion: {
    getPricingOptions: resolveAnthropicPricingOptions,
    handlePayload: buildAnthropicPayload,
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_ANTHROPIC_CHAT_COMPLETION === '1',
  },
  provider: ModelProvider.Anthropic,
});

export const LobeAnthropicAI = createAnthropicCompatibleRuntime(params);

export default LobeAnthropicAI;
