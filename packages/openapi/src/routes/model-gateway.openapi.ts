import { routeDoc } from '../common/openapi';
import {
  AnthropicCompatErrorSchema,
  AnthropicMessageSchema,
  AnthropicModelListSchema,
  AnthropicModelSchema,
  AnthropicStreamEventSchema,
  ChatCompletionChunkSchema,
  ChatCompletionSchema,
  OpenAICompatErrorSchema,
  OpenAIModelListSchema,
  OpenAIModelSchema,
} from '../types/model-gateway.type';

const MODEL_IDS =
  "Model ids are `<provider>/<model>` (`lobehub/deepseek-flash`, `openrouter/openai/gpt-4o`), one per enabled chat model of the caller's enabled providers; providers only the caller's device reaches are left out. A bare model id resolves to the first provider that offers it.";

const openAI = { errorSchema: OpenAICompatErrorSchema, tags: ['openai'] };

/** `{id}` is the rest of the path: model ids contain `/`, sent raw or percent-encoded. */
const modelIdParameter = [
  {
    description: 'A model id from the list, e.g. `openrouter/openai/gpt-4o`',
    in: 'path' as const,
    name: 'id',
    required: true,
    schema: { type: 'string' as const },
  },
];
const anthropic = { errorSchema: AnthropicCompatErrorSchema, tags: ['anthropic'] };

export const openAIModelListDoc = routeDoc({
  ...openAI,
  data: OpenAIModelListSchema,
  description: `OpenAI-compatible model list: point an OpenAI SDK at \`/api/v1/openai/v1\` and call \`models.list()\`. ${MODEL_IDS}`,
  envelope: false,
  operationId: 'openai.listModels',
  summary: 'List models (OpenAI-compatible)',
});

export const openAIModelDoc = routeDoc({
  ...openAI,
  data: OpenAIModelSchema,
  envelope: false,
  errors: [404],
  operationId: 'openai.getModel',
  parameters: modelIdParameter,
  summary: 'Get a model (OpenAI-compatible)',
});

export const chatCompletionDoc = routeDoc({
  ...openAI,
  data: ChatCompletionSchema,
  description: `OpenAI Chat Completions: point an OpenAI SDK at \`/api/v1/openai/v1\` and call \`chat.completions.create\`. Runs one turn on the caller's own provider settings and credits, like the chat UI; nothing is stored. Supported: \`messages\` (text and \`image_url\` parts, tool calls and results), \`tools\` / \`tool_choice\`, \`max_completion_tokens\` (or \`max_tokens\`), \`temperature\`, \`top_p\`, \`frequency_penalty\`, \`presence_penalty\`, \`reasoning_effort\`, \`response_format\`, \`stream\` and \`stream_options.include_usage\`; other fields are ignored. Reasoning comes back as \`reasoning_content\`. With \`stream: true\` the body is \`text/event-stream\`: \`data:\` chunks ending with \`data: [DONE]\`. ${MODEL_IDS}`,
  envelope: false,
  errors: [400, 402, 404],
  operationId: 'openai.createChatCompletion',
  streamContent: { 'text/event-stream': { schema: ChatCompletionChunkSchema } },
  summary: 'Create a chat completion (OpenAI-compatible)',
});

export const anthropicModelListDoc = routeDoc({
  ...anthropic,
  data: AnthropicModelListSchema,
  description: `Anthropic-compatible model list: point an Anthropic SDK at \`/api/v1/anthropic\` and call \`models.list()\`. Pages with \`limit\` (1–1000, default 20), \`after_id\` and \`before_id\`. ${MODEL_IDS}`,
  envelope: false,
  operationId: 'anthropic.listModels',
  summary: 'List models (Anthropic-compatible)',
});

export const anthropicModelDoc = routeDoc({
  ...anthropic,
  data: AnthropicModelSchema,
  envelope: false,
  errors: [404],
  operationId: 'anthropic.getModel',
  parameters: modelIdParameter,
  summary: 'Get a model (Anthropic-compatible)',
});

export const anthropicMessageDoc = routeDoc({
  ...anthropic,
  data: AnthropicMessageSchema,
  description: `Anthropic Messages API: point an Anthropic SDK or Claude Code at \`/api/v1/anthropic\` with a LobeHub API key (\`x-api-key\` or \`Authorization: Bearer\`; restricted keys need \`model:invoke\`). Any enabled chat model can answer, not only Claude. Supported: \`system\`, \`messages\` (text, images, tool use and results, thinking blocks), \`tools\` / \`tool_choice\`, \`max_tokens\`, \`temperature\`, \`top_p\`, \`thinking\` and \`stream\`; other fields are ignored. With \`stream: true\` the body is \`text/event-stream\` with the Messages API events. ${MODEL_IDS}`,
  envelope: false,
  errors: [400, 402, 404],
  operationId: 'anthropic.createMessage',
  streamContent: { 'text/event-stream': { schema: AnthropicStreamEventSchema } },
  summary: 'Create a message (Anthropic-compatible)',
});
