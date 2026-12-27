import { type FormValues, useForm } from '@lobehub/ui/form';
import { act, renderHook } from '@testing-library/react';
import type { AiModelSettings, AiProviderModelListItem } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiModelSelectors, aiProviderSelectors, useAiInfraStore } from '@/store/aiInfra';

import { canConfigureContextCachingTTL } from '../../CreateNewModelModal/utils';
import { useSaveModelConfig } from '../useSaveModelConfig';
import { getModelConfigInitialValues } from '../utils';

const model = {
  abilities: { functionCall: true, reasoning: true },
  displayName: 'GPT-6.2 Sol',
  enabled: true,
  id: 'gpt-6.2-sol',
  settings: {},
  source: 'builtin',
  type: 'chat',
};

const updateAiModelsConfig = vi.fn();
const updateModelReasoningConfig = vi.fn();

const save = (values: object, options?: { preferencesOnly?: boolean }) =>
  renderHook(() => useSaveModelConfig(model.id, options)).result.current({ ...model, ...values });

describe('useSaveModelConfig', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useAiInfraStore.setState({
      activeAiProvider: 'chatgpt',
      aiProviderDetailMap: {},
      aiModelListMap: { chatgpt: [model] },
      builtinAiModelList: [],
      updateAiModelsConfig,
      updateModelReasoningConfig,
    } as never);
  });

  it('saves only the personal setting when the model itself was not edited', async () => {
    await save({ preserveThinking: true });

    expect(updateModelReasoningConfig).toHaveBeenCalledWith(
      'gpt-6.2-sol',
      'chatgpt',
      { preserveThinking: true },
      { silent: true },
    );
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
  });

  it('saves an edited model without touching an untouched personal setting', async () => {
    await save({ displayName: 'Sol' });

    expect(updateAiModelsConfig).toHaveBeenCalledWith(
      'gpt-6.2-sol',
      'chatgpt',
      expect.objectContaining({ displayName: 'Sol' }),
    );
    expect(updateModelReasoningConfig).not.toHaveBeenCalled();
  });

  it('clears only the duration on Auto without pinning card defaults', async () => {
    const settings: AiModelSettings = {
      disabledParams: ['temperature'],
      extendParams: ['disableContextCaching'],
      reasoningEffort: { levels: ['high'] },
      searchImpl: 'params',
      searchProvider: 'brave',
    };
    const claude: AiProviderModelListItem = {
      abilities: { search: true },
      contextWindowTokens: 200_000,
      displayName: 'Claude Sonnet 4.6',
      enabled: true,
      id: 'claude-sonnet-4-6',
      settings: { ...settings, contextCachingTTL: '1h' },
      source: 'builtin',
      type: 'chat',
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [claude] },
    });
    const saveClaude = renderHook(() => useSaveModelConfig(claude.id)).result.current;

    await saveClaude({ ...claude, settings: { ...settings, contextCachingTTL: 'auto' } });

    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const [id, provider, payload] = updateAiModelsConfig.mock.calls[0];
    expect([id, provider]).toEqual(['claude-sonnet-4-6', 'anthropic']);
    const encoded = JSON.stringify(payload);
    expect(JSON.parse(encoded)).toStrictEqual({
      editedSettings: ['contextCachingTTL'],
      settings: {
        extendParams: ['disableContextCaching'],
        reasoningEffort: { levels: ['high'] },
      },
    });
    expect(updateModelReasoningConfig).not.toHaveBeenCalled();
  });

  it('drops a stale duration if the current endpoint hides the field', async () => {
    const card: AiProviderModelListItem = {
      enabled: true,
      id: 'claude-opus-5-6',
      settings: { contextCachingTTL: '5m', extendParams: ['urlContext'] },
      type: 'chat',
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const { result } = renderHook(() => {
      const baseURL = useAiInfraStore(
        (s) => aiProviderSelectors.activeProviderConfig(s)?.keyVaults?.baseURL,
      );
      const form = useForm<FormValues>({ initialValues: { ...card } });
      const submit = useSaveModelConfig(card.id);
      const visible = canConfigureContextCachingTTL('anthropic', card.id, card.type, baseURL);
      return { form, submit, visible };
    });
    expect(result.current.visible).toBe(true);
    act(() => {
      useAiInfraStore.setState({
        aiModelListMap: {
          anthropic: [{ ...card, settings: { ...card.settings, contextCachingTTL: '1h' } }],
        },
        aiProviderDetailMap: { anthropic: { keyVaults: { baseURL: 'https://proxy.invalid/v1' } } },
      } as never);
    });
    const { form, submit, visible } = result.current;
    expect(visible).toBe(false);
    expect(form.getValue('settings.contextCachingTTL')).toBe('5m');
    await submit({
      ...form.getValues(),
      settings: { ...card.settings, contextCachingTTL: 'auto' },
    });
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
    await submit({ ...form.getValues(), displayName: 'Renamed' });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const [, , patch] = updateAiModelsConfig.mock.calls[0];
    expect(patch.displayName).toBe('Renamed');
    expect(patch.settings.extendParams).toEqual(['urlContext']);
    expect(patch.settings).not.toHaveProperty('contextCachingTTL');
  });

  it.each([
    ['anthropic', 'private-chat'],
    ['bedrock', 'anthropic.claude-v2'],
  ])('does not copy a hidden %s duration from a shared model', async (provider, id) => {
    const card: AiProviderModelListItem = {
      enabled: true,
      id,
      settings: { contextCachingTTL: '5m' },
      type: 'chat',
      workspaceOverrides: ['contextCachingTTL'],
    };
    useAiInfraStore.setState({
      activeAiProvider: provider,
      aiModelListMap: { [provider]: [card] },
    });
    const submit = renderHook(() => useSaveModelConfig(id)).result.current;
    await submit({ ...card, displayName: 'Renamed' });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    expect(updateAiModelsConfig.mock.calls[0][2].settings).not.toHaveProperty('contextCachingTTL');
  });

  it('leaves a concurrent type change intact unless the user also changed the type', async () => {
    const card: AiProviderModelListItem = {
      enabled: true,
      id: 'claude-opus-5-6',
      source: 'builtin',
      type: 'chat',
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const first = renderHook(() => useSaveModelConfig(card.id)).result.current;
    useAiInfraStore.setState({
      aiModelListMap: { anthropic: [{ ...card, type: 'image' }] },
    });
    const values = { ...card, settings: { contextCachingTTL: '1h' } };
    await first(values);
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const encoded = JSON.stringify(updateAiModelsConfig.mock.calls[0][2]);
    expect(JSON.parse(encoded)).toStrictEqual({
      editedSettings: ['contextCachingTTL'],
      settings: values.settings,
    });

    updateAiModelsConfig.mockClear();
    const second = renderHook(() => useSaveModelConfig(card.id)).result.current;
    await second(values);
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    expect(updateAiModelsConfig.mock.calls[0][2]).toMatchObject({
      settings: values.settings,
      type: 'chat',
    });
  });

  it('includes the editable definition on the first save of another member’s custom model', async () => {
    const shared: AiProviderModelListItem = {
      abilities: { vision: true },
      contextWindowTokens: 128_000,
      displayName: 'Team Claude',
      enabled: true,
      id: 'claude-opus-4-7-team',
      workspaceOverrides: [
        'abilities',
        'contextWindowTokens',
        'displayName',
        'config',
        'contextCachingTTL',
        'extendParams',
        'reasoningEffort',
        'ttsVoice',
      ],
      settings: { extendParams: ['disableContextCaching'], searchImpl: 'tool' },
      source: 'custom',
      type: 'chat',
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [shared] },
    });
    const submit = renderHook(() => useSaveModelConfig(shared.id)).result.current;
    await submit({ ...shared });
    expect(updateAiModelsConfig).not.toHaveBeenCalled();

    // A caller row may have appeared while a first edit was open.
    useAiInfraStore.setState({
      aiModelListMap: { anthropic: [{ ...shared, workspaceCache: { hasDefinition: true } }] },
    });
    await submit({
      ...shared,
      workspaceOverrides: [],
      settings: { ...shared.settings, contextCachingTTL: '1h' },
    });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const encoded = JSON.stringify(updateAiModelsConfig.mock.calls[0][2]);
    expect(JSON.parse(encoded)).toStrictEqual({
      abilities: { vision: true },
      cacheDurationOnly: true,
      contextWindowTokens: 128_000,
      displayName: 'Team Claude',
      editedSettings: ['contextCachingTTL', 'extendParams', 'reasoningEffort', 'ttsVoice'],
      settings: { contextCachingTTL: '1h', extendParams: ['disableContextCaching'] },
      type: 'chat',
    });
  });

  it('retains shared overrides on a catalog model without pinning inherited settings', async () => {
    const card: AiProviderModelListItem = {
      abilities: { vision: false },
      contextWindowTokens: 200_000,
      displayName: 'Shared Claude',
      enabled: true,
      id: 'claude-sonnet-4-6',
      settings: { extendParams: ['urlContext'], reasoningEffort: { levels: ['high'] } },
      source: 'builtin',
      type: 'chat',
      workspaceCache: { hasDefinition: false },
      workspaceOverrides: ['abilities', 'contextWindowTokens', 'displayName', 'extendParams'],
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const submit = renderHook(() => useSaveModelConfig(card.id)).result.current;
    await submit({ ...card, settings: { ...card.settings, contextCachingTTL: 'auto' } });
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
    await submit({ ...card, settings: { ...card.settings, contextCachingTTL: '1h' } });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const [, , value] = updateAiModelsConfig.mock.calls[0];
    expect(value).toMatchObject({
      abilities: { vision: false },
      cacheDurationOnly: true,
      contextWindowTokens: 200_000,
      displayName: 'Shared Claude',
      editedSettings: ['contextCachingTTL', 'extendParams'],
      settings: { contextCachingTTL: '1h', extendParams: ['urlContext'] },
    });
    expect(value).not.toHaveProperty('workspaceOverrides');
  });

  it('marks only a duration edit when duplicate rows could seed an inherited definition', async () => {
    const card: AiProviderModelListItem = {
      enabled: true,
      id: 'claude-opus-5-6',
      settings: { contextCachingTTL: '1h' },
      type: 'chat',
      workspaceHasMultipleRows: true,
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const submit = renderHook(() => useSaveModelConfig(card.id)).result.current;
    const reset = { ...card, settings: { contextCachingTTL: 'auto' } };
    await submit(reset);
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const encoded = JSON.stringify(updateAiModelsConfig.mock.calls[0][2]);
    expect(JSON.parse(encoded)).toMatchObject({
      cacheDurationOnly: true,
      contextWindowTokens: null,
      editedSettings: expect.arrayContaining(['contextCachingTTL']),
      settings: {},
    });

    updateAiModelsConfig.mockClear();
    await submit({ ...reset, displayName: 'Renamed' });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    expect(updateAiModelsConfig.mock.calls[0][2]).not.toHaveProperty('cacheDurationOnly');
  });

  it('only changes duration on an existing workspace definition and still saves an intentional rename', async () => {
    const card: AiProviderModelListItem = {
      abilities: { vision: true },
      contextWindowTokens: 1_000_000,
      displayName: 'Claude Opus',
      enabled: true,
      id: 'claude-opus-5-6',
      settings: { extendParams: ['disableContextCaching'], reasoningEffort: { levels: ['high'] } },
      source: 'builtin',
      type: 'chat',
      workspaceCache: { hasDefinition: true },
      workspaceHasMultipleRows: true,
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const submit = renderHook(() => useSaveModelConfig(card.id)).result.current;
    await submit({ ...card });
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
    await submit({ ...card, settings: { ...card.settings, contextCachingTTL: '1h' } });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const encoded = JSON.stringify(updateAiModelsConfig.mock.calls[0][2]);
    expect(JSON.parse(encoded)).toStrictEqual({
      editedSettings: ['contextCachingTTL'],
      settings: { contextCachingTTL: '1h' },
    });

    updateAiModelsConfig.mockClear();
    await submit({ ...card, displayName: 'Renamed' });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const renamed = JSON.stringify(updateAiModelsConfig.mock.calls[0][2]);
    expect(JSON.parse(renamed)).toStrictEqual({
      abilities: {},
      contextWindowTokens: null,
      displayName: 'Renamed',
      editedSettings: ['extendParams', 'reasoningEffort', 'ttsVoice'],
      settings: {},
      type: 'chat',
    });
  });

  it('compares a duration edit against the opening form when workspace rows refresh', async () => {
    const card: AiProviderModelListItem = {
      contextWindowTokens: 1_000_000,
      enabled: true,
      id: 'claude-opus-5-6',
      type: 'chat',
      workspaceCache: { hasDefinition: true },
      workspaceHasMultipleRows: true,
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const { result } = renderHook(() => {
      const visible = useAiInfraStore(aiModelSelectors.getAiModelById(card.id));
      const form = useForm<FormValues>({
        initialValues: { ...getModelConfigInitialValues(visible) },
      });
      const submit = useSaveModelConfig(card.id);
      return { form, submit, visible };
    });
    act(() => {
      result.current.form.setValue('settings.contextCachingTTL', '1h', { asUser: true });
      useAiInfraStore.setState({
        aiModelListMap: {
          anthropic: [
            { ...card, contextWindowTokens: 200_000, workspaceOverrides: ['contextWindowTokens'] },
          ],
        },
      });
    });

    const { form, submit, visible } = result.current;
    expect(visible?.contextWindowTokens).toBe(200_000);
    expect(form.getValues().contextWindowTokens).toBe(1_000_000);
    expect(form.isTouched('contextWindowTokens')).toBe(false);
    await submit(form.getValues());
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    expect(updateAiModelsConfig).toHaveBeenCalledWith(card.id, 'anthropic', {
      editedSettings: ['contextCachingTTL'],
      settings: { contextCachingTTL: '1h' },
    });
  });

  it.each([false, true])(
    'rejects a provider change before either write (preferencesOnly: %s)',
    async (preferencesOnly) => {
      const { result } = renderHook(() => useSaveModelConfig(model.id, { preferencesOnly }));
      act(() => {
        useAiInfraStore.setState({ activeAiProvider: 'anthropic' });
      });
      await expect(
        result.current({ ...model, displayName: 'Changed', preserveThinking: true }),
      ).rejects.toThrow('The active provider changed');
      expect(updateAiModelsConfig).not.toHaveBeenCalled();
      expect(updateModelReasoningConfig).not.toHaveBeenCalled();
    },
  );

  it('skips both writes if the form opened without a provider', async () => {
    useAiInfraStore.setState({ activeAiProvider: undefined });
    await expect(save({ displayName: 'Changed', preserveThinking: true })).resolves.toBeUndefined();
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
    expect(updateModelReasoningConfig).not.toHaveBeenCalled();
  });

  it.each([
    { duplicate: true, own: true, ttl: '5m' as const },
    { duplicate: false, own: true, ttl: '5m' as const },
    { duplicate: false, own: false, ttl: undefined },
  ])(
    'does not rewrite a newer duration on rename (duplicate $duplicate, caller $own)',
    async ({ duplicate, own, ttl }) => {
      const card: AiProviderModelListItem = {
        enabled: true,
        id: 'claude-opus-5-6',
        settings: { contextCachingTTL: ttl, extendParams: ['urlContext'] },
        type: 'chat',
        workspaceCache: own ? { contextCachingTTL: ttl, hasDefinition: true } : undefined,
        workspaceHasMultipleRows: duplicate,
        workspaceOverrides: ['contextCachingTTL', 'extendParams'],
      };
      useAiInfraStore.setState({
        activeAiProvider: 'anthropic',
        aiModelListMap: { anthropic: [card] },
      });
      const submit = renderHook(() => useSaveModelConfig(card.id)).result.current;
      const saved = {
        ...card,
        workspaceCache: { contextCachingTTL: '1h' as const, hasDefinition: true },
      };
      useAiInfraStore.setState({ aiModelListMap: { anthropic: [saved] } });
      await submit({ ...card, displayName: 'Renamed' });
      expect(updateAiModelsConfig).toHaveBeenCalledOnce();
      const [, , patch] = updateAiModelsConfig.mock.calls[0];
      expect(patch.displayName).toBe('Renamed');
      expect(patch.editedSettings).toContain('extendParams');
      expect(patch.editedSettings).not.toContain('contextCachingTTL');
    },
  );

  it.each(['1h', 'auto'])('writes an explicit %s change alongside a rename', async (submitted) => {
    const card: AiProviderModelListItem = {
      enabled: true,
      id: 'claude-opus-5-6',
      type: 'chat',
      workspaceCache: { contextCachingTTL: '5m', hasDefinition: true },
      workspaceHasMultipleRows: true,
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const submit = renderHook(() => useSaveModelConfig(card.id)).result.current;
    await submit({ ...card, displayName: 'Renamed', settings: { contextCachingTTL: submitted } });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const encoded = JSON.stringify(updateAiModelsConfig.mock.calls[0][2]);
    const patch = JSON.parse(encoded);
    expect(patch).not.toHaveProperty('cacheDurationOnly');
    expect(patch.displayName).toBe('Renamed');
    expect(patch.editedSettings).toContain('contextCachingTTL');
    expect(patch.settings).toStrictEqual(
      submitted === 'auto' ? {} : { contextCachingTTL: submitted },
    );
  });

  it('shows the caller’s duration over a shared card and clears it without copying shared fields', async () => {
    const card: AiProviderModelListItem = {
      enabled: true,
      id: 'claude-opus-4-7-team',
      settings: { extendParams: ['urlContext'] },
      type: 'chat',
      workspaceCache: { contextCachingTTL: '5m', hasDefinition: true },
      workspaceOverrides: ['extendParams'],
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const submit = renderHook(() => useSaveModelConfig(card.id)).result.current;
    const initial = getModelConfigInitialValues(card);
    expect(initial?.settings?.contextCachingTTL).toBe('5m');
    expect(card.settings?.contextCachingTTL).toBeUndefined();
    await submit({ ...initial });
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
    await submit({ ...initial, settings: { ...initial?.settings, contextCachingTTL: 'auto' } });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const encoded = JSON.stringify(updateAiModelsConfig.mock.calls[0][2]);
    expect(JSON.parse(encoded)).toStrictEqual({
      editedSettings: ['contextCachingTTL'],
      settings: {},
    });

    const reset = getModelConfigInitialValues({
      ...card,
      settings: { contextCachingTTL: '1h' },
      workspaceCache: { hasDefinition: true },
    });
    expect(reset?.settings?.contextCachingTTL).toBeUndefined();
  });

  it('keeps the displayed deployment alias on an Azure rename', async () => {
    const card: AiProviderModelListItem = {
      config: { deploymentName: 'gpt-5.4' },
      enabled: true,
      id: 'gpt-5.4',
      type: 'chat',
    };
    useAiInfraStore.setState({ activeAiProvider: 'azure', aiModelListMap: { azure: [card] } });
    const submit = renderHook(() => useSaveModelConfig(card.id, { showDeployName: true })).result
      .current;
    await submit({ ...card, displayName: 'Team GPT' });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const [, , value] = updateAiModelsConfig.mock.calls[0];
    expect(value.config).toEqual(card.config);
    expect(value).not.toHaveProperty('editedSettings');
  });

  it('retains only saved capabilities when editing the duration on a workspace model', async () => {
    const card: AiProviderModelListItem = {
      abilities: { audio: true, functionCall: true, vision: false },
      enabled: true,
      id: 'claude-opus-5-6',
      source: 'builtin',
      type: 'chat',
      workspaceAbilities: { audio: true, vision: false },
    };
    useAiInfraStore.setState({
      activeAiProvider: 'anthropic',
      aiModelListMap: { anthropic: [card] },
    });
    const submit = renderHook(() => useSaveModelConfig(card.id)).result.current;
    await submit({ ...card, settings: { contextCachingTTL: '1h' } });
    expect(updateAiModelsConfig).toHaveBeenCalledOnce();
    const [, , value] = updateAiModelsConfig.mock.calls[0];
    expect(value.cacheDurationOnly).toBe(true);
    expect(value.abilities).toStrictEqual({ audio: true, vision: false });
    expect(value.editedSettings).toEqual(['contextCachingTTL']);
    expect(value).not.toHaveProperty('workspaceAbilities');
  });

  it('never writes the model for a user who may only set preferences', async () => {
    await save({ displayName: 'Sol', preserveThinking: false }, { preferencesOnly: true });

    expect(updateModelReasoningConfig).toHaveBeenCalled();
    expect(updateAiModelsConfig).not.toHaveBeenCalled();
  });

  it('hands a failed save to the caller', async () => {
    updateModelReasoningConfig.mockRejectedValue(new Error('offline'));
    await expect(save({ preserveThinking: true })).rejects.toThrow('offline');
  });
});
