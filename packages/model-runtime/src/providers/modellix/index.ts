import { tryGetMimeType } from '@lobechat/utils';
import modellix, {
  getModellixModelTarget,
  getModellixThinkingBudgetRange,
} from 'model-bank/modellix';
import { ModelProvider } from 'model-bank/modelProvider';
import type OpenAI from 'openai';

import type { ExtendedChatCompletionContentPart } from '../../core/contextBuilders/openai';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import type { ChatStreamPayload } from '../../types/chat';
import { parseDataUri } from '../../utils/uriParser';

type ModellixParams = {
  enable_thinking?: boolean;
  frequency_penalty?: number | null;
  max_completion_tokens?: number | null;
  max_tokens?: number | null;
  model: string;
  n?: number | null;
  presence_penalty?: number | null;
  reasoning_effort?: string | null;
  temperature?: number | null;
  thinking?: ChatStreamPayload['thinking'];
  thinkingBudget?: number;
  thinking_budget?: number;
  tool_choice?: OpenAI.ChatCompletionCreateParams['tool_choice'] | string;
  top_p?: number | null;
};

const autoToolChoiceModels = new Set([
  'anthropic/claude-fable-5.1',
  'anthropic/claude-fable-5.2',
  'anthropic/claude-opus-5.5',
  'anthropic/claude-sonnet-5.5',
]);

const cards = new Map(modellix.map((card) => [card.id, card]));

function prepareModelParams<T extends ModellixParams>(payload: T): T {
  const body = { ...payload };
  const card = cards.get(body.model);
  if (!card) return body;

  for (const param of card.settings?.disabledParams ?? []) delete body[param];
  const target = getModellixModelTarget(body.model);
  if (autoToolChoiceModels.has(target) && body.tool_choice && body.tool_choice !== 'none') {
    body.tool_choice = 'auto';
  }
  const extendParams = card.settings?.extendParams ?? [];
  const efforts: readonly string[] = card.settings?.reasoningEffort?.levels ?? [];

  if (target.startsWith('moonshot/')) {
    delete body.n;
    delete body.thinking;
    if (target.startsWith('moonshot/kimi-k3') && body.max_tokens != null) {
      body.max_completion_tokens ??= body.max_tokens;
      delete body.max_tokens;
    }
  }

  if (target.startsWith('zai/')) {
    if (body.max_completion_tokens != null) {
      body.max_tokens ??= body.max_completion_tokens;
      delete body.max_completion_tokens;
    }
    // GLM 5.2 accepts the explicit none effort; thinking.type alone does not disable it.
    if (target === 'zai/glm-5.2' && body.thinking?.type === 'disabled')
      body.reasoning_effort = 'none';
    if (
      target !== 'zai/glm-4.7-flash' ||
      !['enabled', 'disabled'].includes(body.thinking?.type ?? '')
    )
      delete body.thinking;
  }

  if (body.reasoning_effort && !efforts.includes(body.reasoning_effort))
    delete body.reasoning_effort;
  if (target.startsWith('qwen/')) {
    const thinking = body.thinking?.type;
    const supportsToggle = extendParams.includes('thinking');
    if (supportsToggle && (thinking === 'enabled' || thinking === 'disabled')) {
      body.enable_thinking = thinking === 'enabled';
    }
    delete body.thinking;
    if (body.enable_thinking === false) delete body.reasoning_effort;
    const budget = body.thinkingBudget ?? body.thinking_budget;
    delete body.thinking_budget;
    const range = getModellixThinkingBudgetRange(body.model);
    if (
      typeof budget === 'number' &&
      Number.isInteger(budget) &&
      range &&
      budget >= range.min &&
      (range.max === undefined || budget <= range.max) &&
      body.enable_thinking !== false &&
      body.reasoning_effort !== 'none'
    ) {
      delete body.reasoning_effort;
      body.thinking_budget = budget;
    }
    delete body.thinkingBudget;
  }

  if (extendParams.includes('enableAdaptiveThinking') && body.thinking?.type === 'disabled')
    delete body.reasoning_effort;

  if (target === 'anthropic/claude-haiku-4.5') {
    if (body.thinking?.type === 'disabled') body.thinking = { type: 'disabled' };
    if (body.thinking?.type === 'enabled') {
      body.thinking = {
        ...body.thinking,
        budget_tokens: Math.max(1024, body.thinking.budget_tokens ?? 1024),
      };
    }
  }
  return body;
}

export const LobeModellixAI = createOpenAICompatibleRuntime({
  baseURL: 'https://llm.modellix.ai/v1',
  chatCompletion: {
    protectMediaUrls: true,
    supportsAudioInput: true,
    handlePayload: (payload) =>
      prepareModelParams({
        ...payload,
        stream: payload.stream ?? true,
      }) as unknown as OpenAI.ChatCompletionCreateParamsStreaming,
    transformMessages: (messages, model) => {
      if (!cards.get(model)?.abilities?.video) return messages;
      return messages.map((message) => {
        if (message.role !== 'user' || !Array.isArray(message.content)) return message;
        const parts: (OpenAI.ChatCompletionContentPart | ExtendedChatCompletionContentPart)[] =
          message.content;
        return {
          ...message,
          content: parts.map((part) => {
            if (part.type !== 'video_url') return part;
            const url = part.video_url.url;
            const source = parseDataUri(url);
            const format =
              source.mimeType ??
              (source.type === 'url' ? tryGetMimeType(new URL(url).pathname) : undefined);
            if (!format?.startsWith('video/')) {
              throw new Error(
                'Modellix video input requires a URL with a video file extension or a video data URL.',
              );
            }
            return { type: 'file' as const, file: { file_id: url, format } };
          }),
        };
      });
    },
  },
  generateObject: {
    supportsAudioInput: true,
    handlePayload: (payload, request) => {
      if (!cards.has(payload.model)) return request;
      const body = prepareModelParams({ ...request, thinking: payload.thinking });
      if (body.tool_choice === 'auto' && request.tool_choice && request.tool_choice !== 'auto') {
        const name =
          typeof request.tool_choice === 'object' && 'function' in request.tool_choice
            ? request.tool_choice.function.name
            : undefined;
        const content = name
          ? `You must respond by calling the \`${name}\` tool. Do not reply with plain text.`
          : 'You must respond by calling one of the provided tools. Do not reply with plain text.';
        body.messages = [{ role: 'system', content }, ...body.messages];
      }
      return body;
    },
  },
  models: {
    transformModel: (item) => {
      const { id } = item;
      const card = cards.get(id);
      if (!card) {
        const name = 'name' in item && typeof item.name === 'string' ? item.name : undefined;
        return { id, ...(name ? { displayName: name } : {}), type: 'chat' };
      }
      const { abilities, ...details } = card;
      return { ...details, ...abilities };
    },
  },
  provider: ModelProvider.Modellix,
});
