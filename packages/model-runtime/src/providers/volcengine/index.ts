import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { mapResponseFormatToResponsesText } from '../../core/protocols/openaiResponses/responseFormat';
import type { ChatStreamPayload } from '../../types';
import { createVolcengineImage } from './createImage';
import { createVolcengineVideo } from './video/createVideo';
import { handleVolcengineVideoWebhook } from './video/handleCreateVideoWebhook';

const isVolcengineReasoningEffortModel = (model: string) => {
  const normalizedModel = model.toLowerCase();

  return normalizedModel.includes('deepseek-v4') || normalizedModel.includes('glm-5-2');
};

/**
 * `thinking.type` values Ark accepts. The runtime's own union is wider — it also
 * carries `adaptive`, which is Anthropic's "let the model decide" and which Ark
 * rejects outright:
 *
 *     The parameter `type` specified in the request are not valid:
 *     invalid value adaptive.
 *
 * That reached here from a real caller, not a hypothetical one: `/api/v1/anthropic`
 * relays an Anthropic client's request body, and Claude Code sends
 * `thinking: {type: 'adaptive'}` on every request regardless of which model it
 * has been pointed at. Forwarding whatever arrived turned that into a 400 on
 * every turn.
 *
 * Anything outside this set is dropped rather than translated. Omitting the
 * field leaves Ark on the model's own default, which is what "let the model
 * decide" asks for — and unlike a guessed mapping it cannot fail the request.
 */
const ARK_THINKING_TYPES = new Set(['enabled', 'disabled']);

const arkThinking = (thinking: any) =>
  ARK_THINKING_TYPES.has(thinking?.type) ? thinking : undefined;

/**
 * Current Doubao Seed and Coze models return their reasoning as `encrypted_content`,
 * which Ark needs back unchanged on the next tool-call turn: without it the model
 * silently loses its earlier reasoning. Only our Responses path stores and replays
 * that field, so these families use it by default.
 *
 * An `ep-…` endpoint id is not matched on purpose. It says nothing about the model
 * behind it, and Ark does not serve fine-tuned or smart-routing endpoints through
 * Responses. An endpoint gets this path through a model whose id names the family and
 * whose deployment name is the endpoint, or through the provider's Responses switch.
 *
 * @see https://docs.volcengine.com/docs/ark/responses-api-deep-thinking
 * @see https://docs.volcengine.com/docs/ark/responses-api-migration
 */
const isResponsesByDefaultModel = (model: string) => /^(?:doubao-seed|coze)-/i.test(model);

const resolveVolcengineReasoningParams = (
  model: string,
  thinking: any,
  reasoning_effort: any,
  isResponses = false,
) => {
  let targetThinking = arkThinking(thinking);
  let targetReasoningEffort = reasoning_effort;

  if (isVolcengineReasoningEffortModel(model)) {
    if (thinking?.type === 'disabled') {
      targetThinking = { type: 'disabled' };
      targetReasoningEffort = 'minimal';
    } else if (thinking?.type === 'enabled' || reasoning_effort) {
      targetThinking = { type: 'enabled' };
      let effort = reasoning_effort || 'high';
      if (isResponses && effort === 'max') {
        effort = 'high';
      }
      targetReasoningEffort = effort;
    }
  }

  return {
    thinking: targetThinking,
    reasoning_effort: targetReasoningEffort,
  };
};

export const LobeVolcengineAI = createOpenAICompatibleRuntime({
  baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
  chatCompletion: {
    handlePayload: (payload) => {
      // Ark addresses models by their catalog (deployment) name, not the
      // logical id the builtin cards ship with (`deepseek-v4-pro-ga` vs
      // `deepseek-v4-pro-ga-260813`): sending the bare id 404s with
      // InvalidEndpointOrModel.NotFound. Same pattern as spark/azureOpenai.
      const { deploymentName, enabledSearch, model, thinking, reasoning_effort, ...rest } = payload;
      const requestModel = deploymentName ?? model;

      // `apiMode` is only set when the user touched the provider's Responses switch, and
      // that choice wins. Built-in search exists on Responses alone, so it ignores it.
      // Decided here rather than with `useResponseModels`, which would also move every
      // other model back to Chat Completions while the switch is on.
      if (enabledSearch || (!rest.apiMode && isResponsesByDefaultModel(model))) {
        return {
          ...rest,
          model: requestModel,
          apiMode: 'responses',
          enabledSearch,
        } as ChatStreamPayload;
      }

      // Family detection runs on the logical `model`, not `requestModel`:
      // deploymentName can be a custom alias (e.g. `prod-endpoint`) that hides
      // the deepseek-v4 / glm-5-2 family and would skip the reasoning-effort
      // mapping. requestModel stays reserved for the outgoing payload.
      const params = resolveVolcengineReasoningParams(model, thinking, reasoning_effort, false);

      return {
        ...rest,
        model: requestModel,
        ...(params.thinking?.type && { thinking: { type: params.thinking.type } }),
        ...(params.reasoning_effort && { reasoning_effort: params.reasoning_effort }),
      } as any;
    },
  },
  createImage: createVolcengineImage,
  createVideo: createVolcengineVideo,
  debug: {
    chatCompletion: () => process.env.DEBUG_VOLCENGINE_CHAT_COMPLETION === '1',
    responses: () => process.env.DEBUG_VOLCENGINE_RESPONSES === '1',
  },
  handleCreateVideoWebhook: handleVolcengineVideoWebhook,
  provider: ModelProvider.Volcengine,
  responses: {
    handlePayload: (payload) => {
      const {
        deploymentName,
        enabledSearch,
        model,
        response_format,
        text,
        tools,
        thinking,
        reasoning_effort,
        ...rest
      } = payload;
      const requestModel = deploymentName ?? model;
      const params = resolveVolcengineReasoningParams(model, thinking, reasoning_effort, true);

      const volcengineTools = enabledSearch
        ? [
            ...(tools || []),
            {
              function: {
                sources: ['douyin', 'moji', 'toutiao'], // Additional search sources (Douyin Baike, Moji Weather, Toutiao, etc.)
              },
              type: 'web_search',
            },
          ]
        : tools;

      return {
        ...rest,
        model: requestModel,
        text: mapResponseFormatToResponsesText(response_format, text),
        tools: volcengineTools,
        ...(params.thinking?.type && { thinking: { type: params.thinking.type } }),
        ...(params.reasoning_effort && { reasoning_effort: params.reasoning_effort }),
      } as any;
    },
    prepareRequest: (payload) => {
      // Ark does not document this OpenAI field; it carries the user id for nothing.
      const { safety_identifier: _safetyIdentifier, ...arkPayload } = payload;

      return { payload: arkPayload };
    },
  },
  videoGenerationCapabilities: { completionModes: ['webhook'] },
});
