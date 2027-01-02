import type Anthropic from '@anthropic-ai/sdk';
import debug from 'debug';
import type { Pricing } from 'model-bank';

import { stripUnsupportedClaudeAssistantPrefill } from '../../../providers/anthropic/claudePrefill';
import { rejectsForcedToolChoice } from '../../../providers/anthropic/modelId';
import type { GenerateObjectOptions, GenerateObjectPayload } from '../../../types';
import { systemPromptText as joinSystemPrompts } from '../../../utils/systemPromptText';
import { buildAnthropicInitialUsage } from '../../usageConverters/anthropic';
import { withUsageCost } from '../../usageConverters/utils/withUsageCost';
import { buildAnthropicMessages, buildAnthropicTools } from './messages';
import { withAcceptedToolUseIds } from './toolUseId';

const log = debug('lobe-model-runtime:anthropic:generate-object');

export interface AnthropicGenerateObjectConfig {
  /**
   * Send `tool_choice: { type: 'auto' }` plus a prompt instruction instead of a
   * forced tool choice, for endpoints that reject `any` / `tool` in the current
   * request (for example while thinking is enabled). Unlike the Claude path for
   * models that reject forced tool use, this does not add `strict` to the tool.
   */
  autoToolChoice?: boolean;
  bedrock?: boolean;
  maxTokens?: number;
  requestModel?: string;
  requestParams?: Pick<Anthropic.MessageCreateParamsNonStreaming, 'output_config' | 'thinking'>;
  schemaToolChoice?: 'any' | 'tool';
  schemaToolStrict?: boolean;
}

interface AnthropicToolUseLike {
  input?: unknown;
  name?: string;
  type?: string;
}

export interface AnthropicGenerateObjectResponse {
  content?: AnthropicToolUseLike[];
  usage?: Anthropic.Messages.Usage | null;
}

export const buildAnthropicGenerateObjectRequest = async (
  payload: GenerateObjectPayload,
  config?: AnthropicGenerateObjectConfig,
): Promise<{
  requestParams: Anthropic.MessageCreateParamsNonStreaming;
  schemaToolName?: string;
}> => {
  const { schema, messages, model, tools } = payload;

  log('generateObject called with model: %s', model);
  log('schema: %O', schema);
  log('messages count: %d', messages.length);

  const systemPromptText = joinSystemPrompts(messages);
  const user_messages = messages.filter((m) => m.role !== 'system');
  // Key the prefill guard on the model actually sent: a custom logical id the
  // parser doesn't recognize can map to a Claude 4.6+/5 `requestModel`, which
  // would otherwise skip the strip and 400 on a trailing assistant turn.
  const anthropicMessages = stripUnsupportedClaudeAssistantPrefill(
    config?.requestModel ?? model,
    await buildAnthropicMessages(
      withAcceptedToolUseIds(user_messages, model, config?.requestModel ?? model),
    ),
  );

  log('converted %d messages to Anthropic format', anthropicMessages.length);

  let finalTools;
  let tool_choice: Anthropic.ToolChoiceAuto | Anthropic.ToolChoiceAny | Anthropic.ToolChoiceTool;
  let schemaToolName: string | undefined;
  // Check both the logical model id and the mapped request model: a router may map
  // `claude-fable-5-1` to an opaque deployment / inference-profile id that
  // `rejectsForcedToolChoice` cannot parse, and forced tool_choice would still 400.
  const forcedToolChoiceRejected = [model, config?.requestModel].some(
    (id): id is string => !!id && rejectsForcedToolChoice(id),
  );
  const useAutoToolChoice = forcedToolChoiceRejected || !!config?.autoToolChoice;
  // With `tool_choice: auto` nothing forces the model to call a tool, so the
  // official migration guide asks callers to state the requirement in the prompt.
  // Without it the model may answer in plain text and the parser silently returns
  // `undefined` / `[]` to callers that expect structured output.
  // https://platform.claude.com/docs/en/models/fable-5-1/whats-new-fable-5-1#forced-tool-use-is-not-supported
  let toolUseInstruction: string | undefined;
  if (tools) {
    finalTools = buildAnthropicTools(tools);
    tool_choice = useAutoToolChoice ? { type: 'auto' } : { type: 'any' };
    if (useAutoToolChoice) {
      toolUseInstruction =
        'You must respond by calling one of the provided tools. Do not reply with plain text.';
    }
  } else if (schema) {
    // Convert OpenAI-style schema to Anthropic tool format
    const tool: Anthropic.ToolUnion = {
      description:
        schema.description || 'Generate structured output according to the provided schema',
      input_schema: schema.schema as Anthropic.Tool.InputSchema,
      name: schema.name || 'structured_output',
      // Without forced tool_choice, `strict: true` is what keeps the arguments
      // schema-valid. Respect an explicit `strict: false` opt-out though: strict
      // mode requires every declared property to be required, and schemas with
      // optional fields would otherwise fail validation with a 400.
      ...(forcedToolChoiceRejected
        ? { strict: schema.strict !== false }
        : config?.schemaToolStrict && schema.strict !== undefined
          ? { strict: schema.strict }
          : {}),
    };
    // Only adapt the strict wire schema. A router can reuse the original on another channel.
    if (
      tool.strict &&
      schema.name === 'BuilderSuggestion' &&
      schema.schema.properties?.suggestions?.type === 'array'
    ) {
      const input = structuredClone(schema.schema);
      const { suggestions } = input.properties;
      delete suggestions.maxItems;

      if (config?.bedrock) {
        for (const key of ['title', 'prompt']) {
          const field = suggestions.items?.properties?.[key];
          if (field?.type === 'string') {
            delete field.minLength;
            delete field.maxLength;
          }
        }
      }

      tool.input_schema = input;
    }
    log('converted tool: %O', tool);

    finalTools = [tool];
    schemaToolName = tool.name;
    tool_choice = useAutoToolChoice
      ? { type: 'auto' }
      : config?.schemaToolChoice === 'any'
        ? { type: 'any' }
        : { name: tool.name, type: 'tool' };
    if (useAutoToolChoice) {
      toolUseInstruction = `You must respond by calling the \`${tool.name}\` tool. Do not reply with plain text.`;
    }
  } else {
    throw new Error('tools or schema is required');
  }

  const systemPrompts =
    systemPromptText || toolUseInstruction
      ? [
          {
            text: [systemPromptText, toolUseInstruction].filter(Boolean).join('\n\n'),
            type: 'text' as const,
          },
        ]
      : undefined;

  return {
    requestParams: {
      max_tokens: config?.maxTokens ?? 64_000,
      messages: anthropicMessages,
      model,
      system: systemPrompts,
      ...config?.requestParams,
      tool_choice,
      tools: finalTools,
    },
    schemaToolName,
  };
};

export const emitAnthropicGenerateObjectUsage = async (
  response: AnthropicGenerateObjectResponse,
  options?: GenerateObjectOptions,
  pricing?: Pricing,
) => {
  const initialUsage = buildAnthropicInitialUsage(response.usage);
  if (initialUsage) {
    await options?.onUsage?.(withUsageCost(initialUsage, pricing));
  }
};

export const parseAnthropicGenerateObjectResponse = (
  response: AnthropicGenerateObjectResponse,
  schemaToolName?: string,
) => {
  const content = response.content ?? [];

  if (schemaToolName) {
    const toolUseBlock = content.find(
      (block) => block.type === 'tool_use' && block.name === schemaToolName,
    );

    if (!toolUseBlock || toolUseBlock.type !== 'tool_use') {
      log('no tool use found in response (expected tool: %s)', schemaToolName);
      return undefined;
    }

    log('extracted tool input: %O', toolUseBlock.input);
    return toolUseBlock.input;
  }

  return content
    .filter((block) => block.type === 'tool_use')
    .map((block) => ({ arguments: block.input, name: block.name }));
};

/**
 * Generate structured output using Anthropic Claude API with Function Calling
 */
export const createAnthropicGenerateObject = async (
  client: Anthropic,
  payload: GenerateObjectPayload,
  options?: GenerateObjectOptions,
  pricing?: Pricing,
  config?: AnthropicGenerateObjectConfig,
) => {
  const { requestParams, schemaToolName } = await buildAnthropicGenerateObjectRequest(
    payload,
    config,
  );
  const finalRequestParams = config?.requestModel
    ? { ...requestParams, model: config.requestModel }
    : requestParams;

  try {
    log('calling Anthropic API with max_tokens: %d', finalRequestParams.max_tokens);

    const response = await client.messages.create(finalRequestParams, {
      headers: options?.headers,
      signal: options?.signal,
    });

    log('received response with %d content blocks', response.content.length);
    log('response: %O', response);

    await emitAnthropicGenerateObjectUsage(response, options, pricing);

    return parseAnthropicGenerateObjectResponse(response, schemaToolName);
  } catch (error) {
    log('generateObject error: %O', error);
    throw error;
  }
};
