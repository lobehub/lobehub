import { LOBE_DEFAULT_MODEL_LIST } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { resolveModelParams } from './resolveModelParams';
import type { ModelCardFacts } from './types';

const cards: ModelCardFacts[] = LOBE_DEFAULT_MODEL_LIST.map((model) => ({
  extendParams: model.settings?.extendParams,
  id: model.id,
  providerId: model.providerId,
  reasoningEffort: model.settings?.reasoningEffort,
}));

const resolve = (model: string, provider: string, preserveThinking?: boolean) =>
  resolveModelParams(
    { agent: { chatConfig: {}, id: 'agt_1' }, model, provider },
    {
      getModelReasoningConfig: async () =>
        preserveThinking === undefined ? undefined : { preserveThinking },
      listModelCards: () => cards,
    },
  );

describe('preserveThinking on the bundled model cards', () => {
  it.each([
    ['openai', 'gpt-6.3-astra'],
    ['openai', 'gpt-5.6-sol'],
    ['chatgpt', 'gpt-6.3-astra'],
    ['xai', 'grok-4.7'],
    ['supergrok', 'grok-4.7'],
    ['zhipu', 'glm-5.4'],
    ['qwen', 'qwen4-max'],
    ['minimax', 'MiniMax-M4'],
    ['minimaxcodingplan', 'MiniMax-M4'],
    ['xiaomimimo', 'mimo-v2.6-pro'],
  ])('%s/%s stays off until the user turns it on', async (provider, model) => {
    expect(await resolve(model, provider)).toMatchObject({
      preserveThinkingForPayload: undefined,
      shouldReplayAssistantReasoning: false,
    });
    expect(await resolve(model, provider, true)).toMatchObject({
      preserveThinkingForPayload: true,
      shouldReplayAssistantReasoning: true,
    });
  });

  it('lists the setting once per model', () => {
    const repeated = cards.filter(
      ({ extendParams }) => extendParams && new Set(extendParams).size !== extendParams.length,
    );
    expect(repeated.map(({ id, providerId }) => `${providerId}/${id}`)).toEqual([]);
  });
});
