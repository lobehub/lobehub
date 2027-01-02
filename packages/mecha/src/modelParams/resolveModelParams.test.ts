import type { LobeAgentChatConfig } from '@lobechat/types';
import type { AiModelReasoningEffortSettings } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import {
  createFrozenModelParamsProviders,
  readFrozenModelFacts,
  resolveHistoryCount,
  resolveModelParams,
} from './resolveModelParams';
import type { ModelCardFacts, ModelParamsProviders, ModelParamsRequest } from './types';

const GPT_EFFORT: AiModelReasoningEffortSettings = {
  default: 'medium',
  levels: ['low', 'medium', 'high'],
};

const cards: ModelCardFacts[] = [
  {
    abilities: { functionCall: true, vision: true },
    displayName: 'GPT-4',
    extendParams: ['urlContext'],
    id: 'gpt-4',
    knowledgeCutoff: '2024-01',
    providerId: 'openai',
    reasoningEffort: GPT_EFFORT,
  },
  {
    abilities: {},
    displayName: 'DeepSeek V4 Pro',
    id: 'deepseek-v4-pro',
    providerId: 'deepseek',
    reasoningEffort: { controlsThinking: true, default: 'high', levels: ['none', 'high', 'max'] },
  },
  { abilities: { functionCall: false }, displayName: 'Plain', id: 'plain', providerId: 'openai' },
  {
    abilities: { vision: true },
    displayName: 'GPT-4 (hub)',
    extendParams: ['urlContext'],
    id: 'gpt-4',
    knowledgeCutoff: '2024-01',
    providerId: 'lobehub',
    reasoningEffort: GPT_EFFORT,
  },
];

const providers = (overrides: Partial<ModelParamsProviders> = {}): ModelParamsProviders => ({
  listModelCards: () => cards,
  ...overrides,
});

const request = (overrides: Partial<ModelParamsRequest> = {}): ModelParamsRequest => ({
  agent: { chatConfig: {}, id: 'agt_1' },
  model: 'gpt-4',
  provider: 'openai',
  topicId: 'tpc_1',
  ...overrides,
});

describe('resolveModelParams', () => {
  describe('extend params', () => {
    it('lets the user row win, treats an emptied row as an opt-out and falls back to the cards', async () => {
      const own = await resolveModelParams(
        request(),
        providers({ getUserModelRow: async () => ({ extendParams: ['thinking'] }) }),
      );
      expect(own.modelExtendParams).toEqual(['thinking']);
      // A user row without its own effort control keeps the card's.
      expect(own.modelHasReasoningControls).toBe(true);

      const optedOut = await resolveModelParams(
        request(),
        providers({ getUserModelRow: async () => ({ extendParams: [] }) }),
      );
      expect(optedOut.modelExtendParams).toEqual([]);

      const fromCard = await resolveModelParams(request(), providers());
      expect(fromCard.modelExtendParams).toEqual(['urlContext']);
      expect(fromCard.modelHasReasoningControls).toBe(true);
    });

    it('falls back to the canonical card for an aggregation provider', async () => {
      const facts = await resolveModelParams(
        request({ provider: 'lobehub' }),
        providers({
          listModelCards: () => [
            { ...cards[3], extendParams: undefined, reasoningEffort: undefined },
            cards[0],
          ],
        }),
      );
      expect(facts.modelExtendParams).toEqual(['urlContext']);
      expect(facts.modelReasoningEffort).toEqual(GPT_EFFORT);
      expect(facts.modelKnowledgeCutoff).toBe('2024-01');
    });

    it('keeps an effort-only own card from inheriting the canonical card extend params', async () => {
      const facts = await resolveModelParams(
        request({ model: 'glm-5', provider: 'opencode' }),
        providers({
          listModelCards: () => [
            {
              abilities: {},
              id: 'glm-5',
              providerId: 'opencode',
              reasoningEffort: { levels: ['low', 'medium', 'high'] },
            },
            {
              abilities: {},
              extendParams: ['enableReasoning', 'reasoningBudgetToken32k'],
              id: 'glm-5',
              providerId: 'qwen',
            },
          ],
        }),
      );
      expect(facts.modelExtendParams).toBeUndefined();
      expect(facts.modelReasoningEffort?.levels).toEqual(['low', 'medium', 'high']);
    });

    it('keeps an effort-only custom model row from inheriting the canonical card extend params', async () => {
      const facts = await resolveModelParams(
        request({ model: 'glm-5', provider: 'my-custom' }),
        providers({
          getUserModelRow: async () => ({
            reasoningEffort: { levels: ['low', 'medium', 'high'] },
          }),
          listModelCards: () => [
            {
              abilities: {},
              extendParams: ['enableReasoning', 'reasoningBudgetToken32k'],
              id: 'glm-5',
              providerId: 'qwen',
            },
          ],
        }),
      );
      expect(facts.modelExtendParams).toBeUndefined();
      expect(facts.modelReasoningEffort?.levels).toEqual(['low', 'medium', 'high']);
    });

    it('applies the effective config to the payload params', async () => {
      const facts = await resolveModelParams(
        request(),
        providers({ getModelReasoningConfig: async () => ({ reasoningEffort: 'high' }) }),
      );
      expect(facts.resolvedExtendParams).toMatchObject({ reasoning_effort: 'high' });
    });

    // The shown default must be the level that is sent.
    it('sends the card default effort when nothing was picked', async () => {
      const facts = await resolveModelParams(request(), providers());
      expect(facts.resolvedExtendParams).toMatchObject({ reasoning_effort: 'medium' });
    });

    it('lets a user row spec win over the card spec', async () => {
      const facts = await resolveModelParams(
        request(),
        providers({
          getUserModelRow: async () => ({
            reasoningEffort: { default: 'high', levels: ['low', 'high'] },
          }),
        }),
      );
      expect(facts.modelReasoningEffort).toEqual({ default: 'high', levels: ['low', 'high'] });
      expect(facts.resolvedExtendParams).toMatchObject({ reasoning_effort: 'high' });
    });

    it('takes an undeclared default from the same model under another provider', async () => {
      const facts = await resolveModelParams(
        request({ provider: 'lobehub' }),
        providers({
          listModelCards: () => [
            { ...cards[3], reasoningEffort: { levels: ['low', 'medium', 'high'] } },
            {
              ...cards[0],
              reasoningEffort: { default: 'high', levels: ['low', 'medium', 'high'] },
            },
          ],
        }),
      );
      expect(facts.modelReasoningEffort?.default).toBe('high');
      expect(facts.resolvedExtendParams).toMatchObject({ reasoning_effort: 'high' });
    });

    it('falls back to the middle level when no card declares a default', async () => {
      const facts = await resolveModelParams(
        request(),
        providers({
          listModelCards: () => [{ ...cards[0], reasoningEffort: { levels: ['high', 'max'] } }],
        }),
      );
      expect(facts.resolvedExtendParams).toMatchObject({ reasoning_effort: 'max' });
    });

    it('lets a user row spec without a default inherit the card default', async () => {
      const facts = await resolveModelParams(
        request(),
        providers({
          getUserModelRow: async () => ({ reasoningEffort: { levels: ['low', 'medium'] } }),
        }),
      );
      expect(facts.modelReasoningEffort).toEqual({ default: 'medium', levels: ['low', 'medium'] });
    });
  });

  describe('image resolution levels', () => {
    const NB3_LEVELS = ['1K', '2K', '4K', '8K'];
    const nb3 = (providerId: string, card: Partial<ModelCardFacts> = {}): ModelCardFacts => ({
      id: 'gemini-nano-banana-3',
      providerId,
      ...card,
    });
    const run = (provider: string, nbCards: ModelCardFacts[]) =>
      resolveModelParams(
        request({
          agent: { chatConfig: { imageResolution: '8K' }, id: 'agt_1' },
          model: 'gemini-nano-banana-3',
          provider,
        }),
        providers({ listModelCards: () => nbCards }),
      );

    it('sends 8K for a card that lists it', async () => {
      const facts = await run('google', [
        nb3('google', { extendParams: ['imageResolution'], imageResolutions: NB3_LEVELS }),
      ]);
      expect(facts.resolvedExtendParams?.imageResolution).toBe('8K');
    });

    it('keeps a provider card without a list on the defaults instead of the canonical 8K', async () => {
      const facts = await run('openrouter', [
        nb3('google', { extendParams: ['imageResolution'], imageResolutions: NB3_LEVELS }),
        nb3('openrouter', { extendParams: ['imageResolution'] }),
      ]);
      expect(facts.resolvedExtendParams).not.toHaveProperty('imageResolution');
    });

    it('takes the list with the extend params when those come from the canonical card', async () => {
      const facts = await run('lobehub', [
        nb3('google', { extendParams: ['imageResolution'], imageResolutions: NB3_LEVELS }),
        nb3('lobehub'),
      ]);
      expect(facts.resolvedExtendParams?.imageResolution).toBe('8K');
    });
  });

  describe('prompt cache lifetime', () => {
    const model = 'claude-opus-4-6';

    it('applies a model preference without agent settings or reasoning lookups', async () => {
      const getModelReasoningConfig = vi.fn();
      const result = await resolveModelParams(
        request({ agent: {}, model, provider: 'anthropic' }),
        providers({
          getModelReasoningConfig,
          getUserModelRow: async () => ({ contextCachingTTL: '5m' }),
        }),
      );

      expect(result.resolvedExtendParams).toEqual({ contextCachingTTL: '5m' });
      expect(getModelReasoningConfig).not.toHaveBeenCalled();
    });

    it('keeps the provider setting alongside a topic reasoning pin and search', async () => {
      const identity = { model, provider: 'anthropic' };
      const result = await resolveModelParams(
        request({ ...identity, searchDecision: { enabledSearch: true, useModelSearch: true } }),
        providers({
          findTopicReasoningPin: async () => ({
            ...identity,
            reasoningConfig: { reasoningEffort: 'low' },
          }),
          getUserModelRow: async () => ({ contextCachingTTL: '1h', reasoningEffort: GPT_EFFORT }),
        }),
      );

      expect(result.resolvedExtendParams).toEqual({
        contextCachingTTL: '1h',
        enabledSearch: true,
        reasoning_effort: 'low',
      });
    });

    it('omits the preference when caching is disabled', async () => {
      const result = await resolveModelParams(
        request({
          agent: { chatConfig: { disableContextCaching: true } },
          model,
          provider: 'anthropic',
        }),
        providers({
          getUserModelRow: async () => ({
            contextCachingTTL: '1h',
            extendParams: ['disableContextCaching'],
          }),
        }),
      );

      expect(result.resolvedExtendParams).toStrictEqual({ enabledContextCaching: false });
    });

    it.each([
      ['openrouter', '1h'],
      ['anthropic', '2h'],
      ['bedrock', undefined],
    ])('omits unsupported or unset values for %s (%s)', async (provider, ttl) => {
      const result = await resolveModelParams(
        request({ model, provider }),
        providers({ getUserModelRow: async () => ({ contextCachingTTL: ttl as never }) }),
      );

      expect(result.resolvedExtendParams).toStrictEqual({});
    });
  });

  describe('reasoning config precedence', () => {
    it('lets the topic pin win over the model-instance config', async () => {
      const facts = await resolveModelParams(
        request(),
        providers({
          findTopicReasoningPin: async () => ({
            model: 'gpt-4',
            provider: 'openai',
            reasoningConfig: { reasoningEffort: 'low' },
          }),
          getModelReasoningConfig: async () => ({ reasoningEffort: 'high' }),
        }),
      );
      expect(facts.resolvedExtendParams).toMatchObject({ reasoning_effort: 'low' });
    });

    it('ignores a pin taken for another model or, in a group topic, for another agent', async () => {
      const getModelReasoningConfig = vi.fn(async () => ({ reasoningEffort: 'high' as const }));
      const otherModel = await resolveModelParams(
        request(),
        providers({
          findTopicReasoningPin: async () => ({
            model: 'gpt-4o',
            provider: 'openai',
            reasoningConfig: { reasoningEffort: 'low' },
          }),
          getModelReasoningConfig,
        }),
      );
      expect(otherModel.resolvedExtendParams).toMatchObject({ reasoning_effort: 'high' });

      const otherAgent = await resolveModelParams(
        request(),
        providers({
          findTopicReasoningPin: async () => ({
            agentId: 'agt_2',
            groupId: 'grp_1',
            model: 'gpt-4',
            provider: 'openai',
            reasoningConfig: { reasoningEffort: 'low' },
          }),
          getModelReasoningConfig,
        }),
      );
      expect(otherAgent.resolvedExtendParams).toMatchObject({ reasoning_effort: 'high' });
    });

    it('treats an empty pin as the defaults but a legacy topic without one as unpinned', async () => {
      const getModelReasoningConfig = vi.fn(async () => ({ reasoningEffort: 'low' as const }));
      const pinned = await resolveModelParams(
        request(),
        providers({
          findTopicReasoningPin: async () => ({
            model: 'gpt-4',
            provider: 'openai',
            reasoningConfig: {},
          }),
          getModelReasoningConfig,
        }),
      );
      expect(getModelReasoningConfig).not.toHaveBeenCalled();
      // An empty pin runs at the card default, not the user-level pick.
      expect(pinned.resolvedExtendParams).toEqual({ reasoning_effort: 'medium' });

      const legacy = await resolveModelParams(
        request(),
        providers({
          findTopicReasoningPin: async () => ({ model: 'gpt-4', provider: 'openai' }),
          getModelReasoningConfig,
        }),
      );
      expect(legacy.resolvedExtendParams).toMatchObject({ reasoning_effort: 'low' });
    });

    it('does not read either source for a model without reasoning extend params', async () => {
      const findTopicReasoningPin = vi.fn();
      const getModelReasoningConfig = vi.fn();
      await resolveModelParams(
        request({ model: 'plain' }),
        providers({ findTopicReasoningPin, getModelReasoningConfig }),
      );
      expect(findTopicReasoningPin).not.toHaveBeenCalled();
      expect(getModelReasoningConfig).not.toHaveBeenCalled();
    });

    it('lets explicit sub-agent overrides win over the instance config', async () => {
      const facts = await resolveModelParams(
        request({
          agent: { chatConfig: {}, subAgentChatConfigOverride: { reasoningEffort: 'low' } },
        }),
        providers({ getModelReasoningConfig: async () => ({ reasoningEffort: 'high' }) }),
      );
      expect(facts.resolvedExtendParams).toMatchObject({ reasoning_effort: 'low' });
    });
  });

  describe('assistant reasoning replay', () => {
    describe('user setting for the model', () => {
      const replayCard: ModelCardFacts = { ...cards[0], extendParams: ['preserveThinking'] };
      /** Declares nothing else, so it has no reasoning control to trigger the read. */
      const replayOnlyCard: ModelCardFacts = {
        abilities: {},
        extendParams: ['preserveThinking'],
        id: 'gpt-4',
        providerId: 'openai',
      };
      const saved = (
        preserveThinking: boolean | undefined,
        overrides: Partial<ModelParamsProviders> = {},
      ) =>
        providers({
          getModelReasoningConfig: async () => ({ preserveThinking }),
          listModelCards: () => [replayCard],
          ...overrides,
        });

      it.each([
        { expected: true, value: undefined },
        { expected: true, value: true },
        { expected: false, value: false },
      ])('resolves a saved value of $value to $expected', async ({ expected, value }) => {
        const facts = await resolveModelParams(request(), saved(value));
        expect(facts.shouldReplayAssistantReasoning).toBe(expected);
        expect(facts.preserveThinkingForPayload).toBe(expected);
        expect(facts.resolvedExtendParams?.preserveThinking).toBe(expected);
      });

      it.each([
        { expected: undefined, value: undefined },
        { expected: true, value: true },
        { expected: false, value: false },
      ])(
        'has no default on the official provider: a saved $value resolves to $expected',
        async ({ expected, value }) => {
          const facts = await resolveModelParams(
            request({ provider: 'lobehub' }),
            saved(value, { listModelCards: () => [{ ...replayCard, providerId: 'lobehub' }] }),
          );
          expect(facts.shouldReplayAssistantReasoning).toBe(expected === true);
          expect(facts.preserveThinkingForPayload).toBe(expected);
        },
      );

      it('has no default when only another provider lists the model', async () => {
        const facts = await resolveModelParams(
          request({ provider: 'aggregator' }),
          saved(undefined),
        );
        expect(facts.shouldReplayAssistantReasoning).toBe(false);
        expect(facts.preserveThinkingForPayload).toBeUndefined();
      });

      it('defaults on for a custom thinking model', async () => {
        const facts = await resolveModelParams(
          request({ model: 'my-model' }),
          saved(undefined, {
            getUserModelRow: async () => ({ abilities: { reasoning: true } }),
          }),
        );
        expect(facts.shouldReplayAssistantReasoning).toBe(true);
      });

      it.each([
        { drop: undefined, expected: true, model: 'claude-opus-5-6', preserve: true },
        { drop: undefined, expected: true, model: 'claude-opus-5-6', preserve: undefined },
        { drop: false, expected: undefined, model: 'claude-opus-5-6', preserve: true },
        { drop: true, expected: undefined, model: 'claude-opus-5-6', preserve: false },
        { drop: undefined, expected: undefined, model: 'claude-sonnet-4-5', preserve: true },
      ])(
        'resolves dropMismatchedThinking $drop on $model with replay $preserve',
        async ({ drop, expected, model, preserve }) => {
          const source = saved(undefined, {
            getModelReasoningConfig: async () => ({
              dropMismatchedThinking: drop,
              preserveThinking: preserve,
            }),
            listModelCards: () => [
              { abilities: { reasoning: true }, id: model, providerId: 'anthropic' },
            ],
          });
          const run = request({ model, provider: 'anthropic' });
          const live = await resolveModelParams(run, source);
          expect(live.resolvedExtendParams?.dropMismatchedThinking).toBe(expected);

          const facts = await readFrozenModelFacts(run, source);
          const frozen = await resolveModelParams(run, createFrozenModelParamsProviders(facts));
          expect(frozen.resolvedExtendParams?.dropMismatchedThinking).toBe(expected);
        },
      );

      it('ignores a value left over in the agent config', async () => {
        // The agent field no longer exists, but stored configs may still carry it.
        const chatConfig = { preserveThinking: true } as LobeAgentChatConfig;
        const facts = await resolveModelParams(
          request({ agent: { chatConfig, id: 'agt_1', subAgentChatConfigOverride: chatConfig } }),
          saved(false),
        );
        expect(facts.shouldReplayAssistantReasoning).toBe(false);
        expect(facts.preserveThinkingForPayload).toBe(false);
        expect(facts.resolvedExtendParams?.preserveThinking).toBe(false);
      });

      it.each([
        { expected: true, override: true, savedValue: false },
        { expected: false, override: false, savedValue: true },
        // `null` names no choice, and still keeps the user's setting out of the run.
        { expected: undefined, override: null, savedValue: true },
        { expected: undefined, override: null, savedValue: undefined },
        { expected: true, override: undefined, savedValue: true },
      ])(
        'lets a run override of $override decide over a saved $savedValue',
        async ({ expected, override, savedValue }) => {
          const facts = await resolveModelParams(
            request({ agent: { chatConfig: {}, preserveThinkingOverride: override } }),
            saved(savedValue),
          );
          expect(facts.preserveThinkingForPayload).toBe(expected);
          expect(facts.shouldReplayAssistantReasoning).toBe(expected === true);
        },
      );

      it('applies to a model whose only control is preserveThinking', async () => {
        const facts = await resolveModelParams(
          request(),
          saved(true, { listModelCards: () => [replayOnlyCard] }),
        );
        expect(facts.shouldReplayAssistantReasoning).toBe(true);
      });

      it('is ignored for a model that does not think', async () => {
        const facts = await resolveModelParams(
          request(),
          saved(true, { listModelCards: () => cards }),
        );
        expect(facts.shouldReplayAssistantReasoning).toBe(false);
        expect(facts.preserveThinkingForPayload).toBeUndefined();
      });

      it('applies to a thinking model whose card declares nothing', async () => {
        const thinkingCard = { ...cards[0], abilities: { reasoning: true } };
        const facts = await resolveModelParams(
          request(),
          saved(true, { listModelCards: () => [thinkingCard] }),
        );
        expect(facts.shouldReplayAssistantReasoning).toBe(true);
        expect(facts.resolvedExtendParams?.preserveThinking).toBe(true);

        // The user's own abilities replace the card's.
        const turnedOff = await resolveModelParams(
          request(),
          saved(true, {
            getUserModelRow: async () => ({ abilities: { functionCall: true } }),
            listModelCards: () => [thinkingCard],
          }),
        );
        expect(turnedOff.shouldReplayAssistantReasoning).toBe(false);
      });

      it('is ignored when only another provider lists the model', async () => {
        const facts = await resolveModelParams(
          request({ provider: 'aggregator' }),
          saved(true, {
            listModelCards: () => [{ ...replayCard, abilities: { reasoning: true } }],
          }),
        );
        expect(facts.shouldReplayAssistantReasoning).toBe(false);
      });

      it('applies to a custom model known only from the user row, frozen or live', async () => {
        const custom = { model: 'my-model', provider: 'my-relay' };
        const source = saved(true, {
          getUserModelRow: async () => ({ abilities: { reasoning: true } }),
        });
        expect(
          (await resolveModelParams(request(custom), source)).shouldReplayAssistantReasoning,
        ).toBe(true);

        const facts = await readFrozenModelFacts(request(custom), source);
        const frozen = createFrozenModelParamsProviders(facts);
        expect(
          (await resolveModelParams(request(custom), frozen)).shouldReplayAssistantReasoning,
        ).toBe(true);
      });

      it('reaches a topic that pinned its effort, and never comes from the pin', async () => {
        const pin = (reasoningConfig: object): Partial<ModelParamsProviders> => ({
          findTopicReasoningPin: async () => ({
            model: 'gpt-4',
            provider: 'openai',
            reasoningConfig,
          }),
        });

        const on = await resolveModelParams(
          request(),
          saved(true, pin({ reasoningEffort: 'low' })),
        );
        expect(on.shouldReplayAssistantReasoning).toBe(true);
        expect(on.resolvedExtendParams).toMatchObject({ reasoning_effort: 'low' });

        const stray = await resolveModelParams(
          request(),
          saved(false, pin({ preserveThinking: true })),
        );
        expect(stray.shouldReplayAssistantReasoning).toBe(false);
      });

      it('is frozen with the run, next to the topic pin', async () => {
        const source = saved(true, {
          findTopicReasoningPin: async () => ({
            model: 'gpt-4',
            provider: 'openai',
            reasoningConfig: { reasoningEffort: 'low' },
          }),
        });
        const facts = await readFrozenModelFacts(request(), source);
        expect(facts.reasoningConfig).toEqual({ preserveThinking: true, reasoningEffort: 'low' });

        const frozen = await resolveModelParams(request(), createFrozenModelParamsProviders(facts));
        expect(frozen.shouldReplayAssistantReasoning).toBe(true);
      });

      it.each([undefined, false])(
        'resolves the same from a frozen run (saved %s)',
        async (value) => {
          const facts = await readFrozenModelFacts(request(), saved(value));
          const frozen = await resolveModelParams(
            request(),
            createFrozenModelParamsProviders(facts),
          );
          expect(frozen.shouldReplayAssistantReasoning).toBe(value === undefined);
        },
      );
    });

    it('forces replay for DeepSeek thinking models unless V4 thinking is disabled', async () => {
      const forced = await resolveModelParams(
        request({ model: 'deepseek-v4-pro', provider: 'deepseek' }),
        providers(),
      );
      expect(forced.shouldReplayAssistantReasoning).toBe(true);
      expect(forced.preserveThinkingForPayload).toBe(true);

      const disabled = await resolveModelParams(
        request({ model: 'deepseek-v4-pro', provider: 'deepseek' }),
        providers({
          getModelReasoningConfig: async () => ({ reasoningEffort: 'none' }),
        }),
      );
      expect(disabled.shouldReplayAssistantReasoning).toBe(false);
    });

    it('forces replay for Meta', async () => {
      const meta = await resolveModelParams(
        request({ model: 'llama-x', provider: 'meta' }),
        providers(),
      );
      expect(meta.shouldReplayAssistantReasoning).toBe(true);
    });
  });

  describe('capabilities', () => {
    it('prefers the frozen snapshot, then the user row, then the cards', async () => {
      const snapshot = await resolveModelParams(
        request({ mediaCapabilities: { vision: false } }),
        providers({ getUserModelRow: async () => ({ abilities: { vision: true } }) }),
      );
      expect(snapshot.capabilities.isCanUseVision('gpt-4', 'openai')).toBe(false);
      // The snapshot never applies to another model.
      expect(snapshot.capabilities.isCanUseVision('gpt-4', 'lobehub')).toBe(true);

      const row = await resolveModelParams(
        request(),
        providers({ getUserModelRow: async () => ({ abilities: { vision: false } }) }),
      );
      expect(row.capabilities.isCanUseVision('gpt-4', 'openai')).toBe(false);

      const card = await resolveModelParams(request(), providers());
      expect(card.capabilities.isCanUseVision('gpt-4', 'openai')).toBe(true);
      expect(card.capabilities.isCanUseAudio('gpt-4', 'openai')).toBe(false);
    });

    it('assumes function calling for an unknown model and honors an explicit false', async () => {
      const facts = await resolveModelParams(request(), providers());
      expect(facts.capabilities.isCanUseFC('unknown', 'openai')).toBe(true);
      expect(facts.capabilities.isCanUseFC('plain', 'openai')).toBe(false);
    });
  });

  describe('chat config passthrough', () => {
    it('keeps the stored agent mode, reads stream and the history window from the config', async () => {
      const facts = await resolveModelParams(
        request({
          agent: {
            chatConfig: { enableAgentMode: true, enableStreaming: false, historyCount: 0 },
          },
          model: 'plain',
        }),
        providers(),
      );
      // A model without function calling does not demote the agent mode.
      expect(facts.enableAgentMode).toBe(true);
      expect(facts.stream).toBe(false);
      expect(facts.historyCount).toBe(1);

      const defaults = await resolveModelParams(request({ agent: {} }), providers());
      expect(defaults.enableAgentMode).toBeUndefined();
      expect(defaults.stream).toBe(true);
      expect(defaults.historyCount).toBeUndefined();
    });

    it('emits enabledSearch only when the decision enables model search', async () => {
      const on = await resolveModelParams(
        request({ searchDecision: { enabledSearch: true, useModelSearch: true } }),
        providers(),
      );
      expect(on.resolvedExtendParams).toMatchObject({ enabledSearch: true });
      const off = await resolveModelParams(
        request({ searchDecision: { enabledSearch: true, useModelSearch: false } }),
        providers(),
      );
      expect(off.resolvedExtendParams?.enabledSearch).toBeUndefined();
    });
  });
});

describe('resolveHistoryCount', () => {
  it('adds the current turn and leaves unset alone', () => {
    expect(resolveHistoryCount(0)).toBe(1);
    expect(resolveHistoryCount(20)).toBe(21);
    expect(resolveHistoryCount(undefined)).toBeUndefined();
    expect(resolveHistoryCount(null)).toBeUndefined();
  });
});

describe('frozen model facts', () => {
  const liveProviders = () => ({
    findTopicReasoningPin: vi.fn<NonNullable<ModelParamsProviders['findTopicReasoningPin']>>(
      async () => ({
        model: 'gpt-4',
        provider: 'openai',
        reasoningConfig: { reasoningEffort: 'low' },
      }),
    ),
    getModelReasoningConfig: vi.fn<NonNullable<ModelParamsProviders['getModelReasoningConfig']>>(
      async () => ({ reasoningEffort: 'high' }),
    ),
    getUserModelRow: vi.fn<NonNullable<ModelParamsProviders['getUserModelRow']>>(async () => ({
      displayName: 'My GPT-4',
    })),
    listModelCards: vi.fn(() => cards),
  });

  it('resolves the same params off the snapshot without reading a single source again', async () => {
    const live = liveProviders();
    const expected = await resolveModelParams(request(), live);

    const facts = await readFrozenModelFacts(request(), live);
    const reads = liveProviders();
    // The live sources are laid underneath on purpose: the snapshot must answer
    // everything, so none of them may be touched.
    const fromSnapshot = await resolveModelParams(request(), {
      ...reads,
      ...createFrozenModelParamsProviders(facts),
    });

    expect(fromSnapshot.modelDisplayName).toBe(expected.modelDisplayName);
    expect(fromSnapshot.modelKnowledgeCutoff).toBe(expected.modelKnowledgeCutoff);
    expect(fromSnapshot.modelExtendParams).toEqual(expected.modelExtendParams);
    expect(fromSnapshot.resolvedExtendParams).toEqual(expected.resolvedExtendParams);
    expect(fromSnapshot.capabilities.isCanUseFC('gpt-4', 'openai')).toBe(true);
    expect(fromSnapshot.capabilities.isCanUseVision('gpt-4', 'openai')).toBe(true);
    expect(reads.findTopicReasoningPin).not.toHaveBeenCalled();
    expect(reads.getModelReasoningConfig).not.toHaveBeenCalled();
    expect(reads.getUserModelRow).not.toHaveBeenCalled();
    expect(reads.listModelCards).not.toHaveBeenCalled();
  });

  it('survives the state round-trip as plain JSON', async () => {
    const facts = await readFrozenModelFacts(request(), liveProviders());
    // Deliberately JSON, not structuredClone: the state is stored as JSON.
    // eslint-disable-next-line unicorn/prefer-structured-clone
    expect(JSON.parse(JSON.stringify(facts))).toEqual(facts);
    // Only the two cards the rules can match, never the whole bank.
    expect(facts.cards.map((card) => `${card.providerId}/${card.id}`)).toEqual([
      'openai/gpt-4',
      'lobehub/gpt-4',
    ]);
  });

  it('freezes the effort an aggregator inherits from a card it does not keep', async () => {
    // OpenRouter `openai/o3`: neither its own card nor the first same-id card
    // carries the control; a later provider's card does.
    const o3 = (providerId: string, reasoningEffort?: AiModelReasoningEffortSettings) => ({
      abilities: {},
      id: 'o3',
      providerId,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    });
    const live = providers({
      getModelReasoningConfig: async () => ({ reasoningEffort: 'high' }),
      listModelCards: () => [
        o3('openrouter'),
        o3('github'),
        o3('vercelaigateway', { levels: ['low', 'medium', 'high'] }),
        o3('openai', { default: 'medium', levels: ['low', 'medium', 'high'] }),
      ],
    });
    const req = request({ model: 'o3', provider: 'openrouter' });

    const facts = await readFrozenModelFacts(req, live);
    expect(facts.cards.map((card) => card.providerId)).toEqual(['openrouter', 'github']);

    const fromSnapshot = await resolveModelParams(req, createFrozenModelParamsProviders(facts));
    expect(fromSnapshot.modelReasoningEffort).toEqual({
      default: 'medium',
      levels: ['low', 'medium', 'high'],
    });
    expect(fromSnapshot.resolvedExtendParams).toMatchObject({ reasoning_effort: 'high' });
  });

  it('keeps the effort the run started with when the user edits it mid-run', async () => {
    const live = liveProviders();
    const facts = await readFrozenModelFacts(request(), live);
    expect(facts.reasoningConfig).toEqual({ reasoningEffort: 'low' });

    // The user re-pins the topic and changes the model-instance config: the
    // running operation must keep answering with what it froze.
    live.findTopicReasoningPin.mockResolvedValue({
      model: 'gpt-4',
      provider: 'openai',
      reasoningConfig: { reasoningEffort: 'high' },
    });
    const later = await resolveModelParams(request(), createFrozenModelParamsProviders(facts));
    expect(later.resolvedExtendParams).toMatchObject({ reasoning_effort: 'low' });
  });

  it('freezes no reasoning source for a model that cannot consume one', async () => {
    const live = liveProviders();
    const facts = await readFrozenModelFacts(request({ model: 'plain' }), live);
    expect(facts.reasoningConfig).toBeUndefined();
    expect(live.findTopicReasoningPin).not.toHaveBeenCalled();
    expect(live.getModelReasoningConfig).not.toHaveBeenCalled();
  });

  it('answers for the frozen model only, so another model cannot inherit its row', async () => {
    const facts = await readFrozenModelFacts(request(), liveProviders());
    const other = await resolveModelParams(
      request({ model: 'plain' }),
      createFrozenModelParamsProviders(facts),
    );
    expect(other.userModelRow).toBeUndefined();
    expect(other.modelDisplayName).toBeUndefined();
    // No card for the compression model in the snapshot: function calling is
    // assumed and no native media is claimed, as for any unknown card.
    expect(other.capabilities.isCanUseFC('plain', 'openai')).toBe(true);
    expect(other.capabilities.isCanUseVision('plain', 'openai')).toBe(false);
  });

  it('merges the user deployment alias over the bundled card when freezing', async () => {
    // Codex P1 (4256356269): a user-configured alias must win over the bundled
    // card, otherwise deployment-catalog providers inject the catalog default
    // and 404 wherever only the user's endpoint exists.
    const live = liveProviders();
    live.getUserModelRow.mockResolvedValue({ deploymentName: 'prod-endpoint' });

    const facts = await readFrozenModelFacts(
      request({ model: 'deepseek-v4-pro', provider: 'deepseek' }),
      live,
    );
    const frozenCard = facts.cards.find((card) => card.providerId === 'deepseek');
    expect(frozenCard?.deploymentName).toBe('prod-endpoint');
    // The bundled card is preserved apart from the alias.
    expect(frozenCard).toMatchObject({ displayName: 'DeepSeek V4 Pro', id: 'deepseek-v4-pro' });
  });

  it('freezes a minimal deployment card for a custom model the bank has no card for', async () => {
    const live = liveProviders();
    live.getUserModelRow.mockResolvedValue({ deploymentName: 'prod-endpoint' });

    // No bundled card under volcengine: the user row alone still names the
    // deployment the transport must inject.
    const facts = await readFrozenModelFacts(
      request({ model: 'deepseek-v4-pro', provider: 'volcengine' }),
      live,
    );
    expect(facts.cards[0]).toEqual({
      deploymentName: 'prod-endpoint',
      id: 'deepseek-v4-pro',
      providerId: 'volcengine',
      // Inherited from the same model under deepseek, frozen resolved.
      reasoningEffort: { controlsThinking: true, default: 'high', levels: ['none', 'high', 'max'] },
    });
    // The canonical card of the same id elsewhere is frozen untouched.
    expect(facts.cards.slice(1)).not.toContainEqual(
      expect.objectContaining({ providerId: 'volcengine' }),
    );
  });

  it('keeps the bundled deployment name when the user row has none', async () => {
    const live = liveProviders();
    live.getUserModelRow.mockResolvedValue({ displayName: 'My model' });

    const facts = await readFrozenModelFacts(
      request({ model: 'deepseek-v4-pro', provider: 'deepseek' }),
      live,
    );
    const frozenCard = facts.cards.find((card) => card.providerId === 'deepseek');
    expect(frozenCard?.deploymentName).toBeUndefined();
  });
});
