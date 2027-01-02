import type { HeterogeneousProviderConfig, HeteroSelectorCapability } from '@lobechat/types';
import { applyHeteroSelection, getHeteroSelectorCapability } from '@lobechat/types';
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { groupAntigravityModels } from './antigravityModels';
import type { ModelCapability } from './selectorView';
import {
  buildSelectorView,
  resolveModelSwitchSelection,
  resolveSelectorShape,
} from './selectorView';

const t = ((key: string) => key) as unknown as TFunction<'chat'>;

const selectorCapabilityOf = (type: string): HeteroSelectorCapability => {
  const capability = getHeteroSelectorCapability(type);
  if (!capability || Object.keys(capability).length === 0) {
    throw new Error(`no selector capability for ${type}`);
  }

  return capability;
};

const capabilityOf = (type: string): ModelCapability => {
  const capability = selectorCapabilityOf(type);
  if (!capability.model) throw new Error(`no model capability for ${type}`);

  return { ...capability, model: capability.model };
};

const viewOf = (provider: HeterogeneousProviderConfig) =>
  buildSelectorView({
    capability: selectorCapabilityOf(provider.type),
    provider,
    t,
    models: [
      {
        id: 'gpt-5.6-sol',
        modelId: 'gpt-5.6-sol',
        providerId: 'codex',
        speedModes: ['normal', 'fast'],
      },
    ],
  });

const dimensionKeys = (provider: HeterogeneousProviderConfig) =>
  viewOf(provider).dimensions.map((dimension) => dimension.key);

describe('named defaults', () => {
  const tn = ((key: string, options?: { name?: string }) =>
    options?.name ? `${key}:${options.name}` : key) as unknown as TFunction<'chat'>;
  const catalog = [
    {
      defaultEffort: 'medium' as const,
      effortLevels: ['low', 'medium', 'max'] as const,
      id: 'gpt-6.3-astra',
      isDefault: true,
      label: 'GPT-6.3 Astra',
      modelId: 'gpt-6.3-astra',
      providerId: 'codex',
    },
    {
      defaultEffort: 'low' as const,
      id: 'gpt-6.1-sol',
      label: 'GPT-6.1 Sol',
      modelId: 'gpt-6.1-sol',
      providerId: 'codex',
    },
  ];
  const view = (provider: HeterogeneousProviderConfig) =>
    buildSelectorView({
      capability: selectorCapabilityOf('codex'),
      models: catalog,
      provider,
      t: tn,
    });

  it('names the model and level that Default routes to', () => {
    const v = view({ type: 'codex' });
    const reasoning = v.dimensions.find((dimension) => dimension.key === 'reasoning');

    expect(v.defaultModelOption).toEqual({
      desc: 'heteroAgent.modelSelector.default',
      label: 'GPT-6.3 Astra',
      routed: true,
      value: 'default',
    });
    expect(reasoning?.options[0]).toMatchObject({
      label: 'heteroAgent.modelSelector.reasoning.medium',
      routed: true,
    });
    expect(v.triggerLabel).toEqual({
      secondaryText: 'heteroAgent.modelSelector.reasoning.medium',
      text: 'GPT-6.3 Astra',
    });
  });

  it('names the default level of the picked model, not of the default one', () => {
    const v = view({ args: ['--model', 'gpt-6.1-sol'], type: 'codex' });

    expect(v.triggerLabel.secondaryText).toBe('heteroAgent.modelSelector.reasoning.light');
  });
});

describe('resolveSelectorShape', () => {
  it('renders nothing for providers with no selector', () => {
    expect(resolveSelectorShape({ type: 'openclaw' }, true).kind).toBe('none');
    expect(resolveSelectorShape(undefined, true).kind).toBe('none');
  });

  it('renders nothing when the caller cannot configure the shared provider', () => {
    expect(resolveSelectorShape({ model: 'opus', type: 'claude-code' }, false).kind).toBe('none');
  });

  it('gives catalog-only providers the bare picker', () => {
    expect(resolveSelectorShape({ type: 'deepseek-harness' }, true).kind).toBe('catalog');
    expect(resolveSelectorShape({ type: 'kimi-code' }, true).kind).toBe('catalog');
    expect(resolveSelectorShape({ type: 'opencode' }, true).kind).toBe('catalog');
    expect(resolveSelectorShape({ type: 'pi' }, true).kind).toBe('catalog');
  });

  it('gives a catalog provider with another dimension the full menu', () => {
    expect(resolveSelectorShape({ type: 'antigravity' }, true).kind).toBe('menu');
    expect(resolveSelectorShape({ type: 'codebuddy' }, true).kind).toBe('menu');
    expect(resolveSelectorShape({ type: 'codex' }, true).kind).toBe('menu');
    expect(resolveSelectorShape({ type: 'qoder' }, true).kind).toBe('menu');
  });

  it('gives static providers the full menu', () => {
    expect(resolveSelectorShape({ type: 'amp' }, true).kind).toBe('menu');
    expect(resolveSelectorShape({ type: 'claude-code' }, true).kind).toBe('menu');
  });
});

describe('Antigravity reasoning selection', () => {
  const capability = capabilityOf('antigravity');
  const model = 'gemini-4-neon';
  const models = groupAntigravityModels(
    ['None', 'High', 'XHigh'].map((level) => {
      const id = `${model}-${level.toLowerCase()}`;
      return { id, label: `Gemini 4 Neon (${level})`, modelId: id, providerId: 'antigravity' };
    }),
  );

  it.each(['high', 'none'] as const)(
    'keeps an explicit %s over a legacy model tier when displaying and migrating the pick',
    (effort) => {
      const view = buildSelectorView({
        capability,
        models,
        provider: { effort, model: `${model}-xhigh`, type: 'antigravity' },
        t,
        topicPin: { effort },
        topicScoped: true,
      });
      expect(view.model).toBe(model);
      expect(view.triggerLabel.secondaryText).toBe(`heteroAgent.modelSelector.reasoning.${effort}`);
      expect(view.dimensions[0]).toMatchObject({
        current: effort,
        source: 'heteroAgent.modelSelector.source.topic',
      });
      expect(view.dimensions[0].options.map(({ value }) => value)).toEqual([
        'default',
        'none',
        'high',
        'xhigh',
      ]);
      expect(view.legacyEffort).toBe(effort);
    },
  );

  it.each(['max', 'default'] as const)(
    'falls back from %s to the confirmed model suffix, then the CLI default',
    (effort) => {
      const read = (id: string) =>
        buildSelectorView({
          capability,
          models,
          provider: { effort, model: id, type: 'antigravity' },
          t,
          topicPin: { effort },
          topicScoped: true,
        }).dimensions[0];
      expect(read(`${model}-xhigh`)).toMatchObject({
        current: 'xhigh',
        source: 'heteroAgent.modelSelector.source.inherited',
      });
      expect(read(model).current).toBe('default');
    },
  );

  it('preserves a native override before the device catalog arrives', () => {
    const view = buildSelectorView({
      capability,
      provider: {
        args: ['--effort=none'],
        effort: 'high',
        model: `${model}-xhigh`,
        type: 'antigravity',
      },
      t,
    });
    expect(view.model).toBe(`${model}-xhigh`);
    expect(view.dimensions[0].current).toBe('none');
  });
});

describe('dimensions per provider', () => {
  it('shows the saved Antigravity variant as a base model and a separate effort', () => {
    const models = [
      {
        effortLevels: ['low', 'medium', 'high'] as const,
        id: 'gemini-4-argon',
        label: 'Gemini 4 Argon',
        modelId: 'gemini-4-argon',
        providerId: 'antigravity',
      },
    ];
    const capability = capabilityOf('antigravity');
    const view = buildSelectorView({
      capability,
      models,
      provider: { model: 'gemini-4-argon-high', type: 'antigravity' },
      t,
    });
    expect(view.model).toBe('gemini-4-argon');
    expect(view.dimensions[0].current).toBe('high');
    expect(view.dimensions[0].options.map(({ value }) => value)).toEqual([
      'default',
      'low',
      'medium',
      'high',
    ]);
    expect(view.triggerLabel.text).toBe('Gemini 4 Argon');
    expect(
      resolveModelSwitchSelection({ capability, effort: 'high', models, value: 'orchestrator' }),
    ).toEqual({ effort: 'default', model: 'orchestrator' });
  });
  it('uses the Codex catalog while preserving reasoning levels through max', () => {
    expect(viewOf({ type: 'codex' }).isCatalogModel).toBe(true);

    const view = viewOf({ effort: 'max', model: 'gpt-6-astra', type: 'codex' });
    expect(view.dimensions[0].options.map((option) => option.value)).toEqual([
      'default',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(view.triggerLabel).toEqual({
      secondaryText: 'heteroAgent.modelSelector.reasoning.max',
      text: 'GPT-6 Astra',
    });
  });

  it('offers Amp mode without inventing a model dimension', () => {
    const dimensions = viewOf({ type: 'amp' }).dimensions;

    expect(dimensions.map((dimension) => dimension.key)).toEqual(['mode']);
    expect(dimensions[0].label).toBe('heteroAgent.modelSelector.mode.label');
  });

  it('keeps reasoning and speed beside the catalog for a fast-capable codex model', () => {
    expect(dimensionKeys({ model: 'gpt-5.6-sol', type: 'codex' })).toEqual(['reasoning', 'speed']);
  });

  it('keeps Normal available for codex models without a fast tier', () => {
    expect(dimensionKeys({ model: 'gpt-5.3-codex-spark', type: 'codex' })).toEqual([
      'reasoning',
      'speed',
    ]);
  });

  it('offers model and reasoning but never speed for claude-code', () => {
    expect(dimensionKeys({ model: 'opus', type: 'claude-code' })).toEqual(['model', 'reasoning']);
  });

  it('keeps a Grok Build reasoning pick available and reflects it in the menu', () => {
    const provider: HeterogeneousProviderConfig = { model: 'grok-4.6', type: 'grok-build' };
    const updated = { ...provider, ...applyHeteroSelection(provider, { effort: 'xhigh' }) };
    const reasoning = viewOf(updated).dimensions.find((dimension) => dimension.key === 'reasoning');

    expect(reasoning).toMatchObject({
      current: 'xhigh',
      valueLabel: 'heteroAgent.modelSelector.reasoning.xhigh',
    });
    expect(reasoning?.options.map((option) => option.value)).toEqual([
      'default',
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(reasoning?.options).toContainEqual({
      label: 'heteroAgent.modelSelector.reasoning.xhigh',
      value: 'xhigh',
    });
  });

  it('loads the CodeBuddy model dimension from its CLI catalog and keeps reasoning in the menu', () => {
    const view = viewOf({ effort: 'high', model: 'gpt-5.4', type: 'codebuddy' });

    expect(view.isCatalogModel).toBe(true);
    expect(view.dimensions.map((dimension) => dimension.key)).toEqual(['reasoning']);
  });

  it('leaves the model dimension to the catalog picker for qoder', () => {
    const view = viewOf({ model: 'qwen3-coder', type: 'qoder' });

    expect(view.isCatalogModel).toBe(true);
    expect(view.dimensions.map((dimension) => dimension.key)).toEqual(['reasoning']);
  });

  it('narrows codex reasoning levels to what the model serves', () => {
    const solLevels = viewOf({ model: 'gpt-5.6-sol', type: 'codex' }).dimensions[0].options;
    const lunaLevels = viewOf({ model: 'gpt-5.6-luna', type: 'codex' }).dimensions[0].options;

    expect(solLevels.map((option) => option.value)).toContain('ultra');
    expect(lunaLevels.map((option) => option.value)).toContain('max');
    expect(lunaLevels.map((option) => option.value)).not.toContain('ultra');
  });

  it('keeps an off-catalog model pickable so the menu never drops the current value', () => {
    const options = viewOf({ model: 'custom-claude', type: 'claude-code' }).dimensions[0].options;

    expect(options[0]).toEqual({ label: 'custom-claude', value: 'custom-claude' });
  });
});

describe('current value surfaced on each dimension', () => {
  it('reflects a hand-authored Amp mode and gives it precedence over the persisted field', () => {
    const view = viewOf({ args: ['--mode=ultra'], mode: 'low', type: 'amp' });

    expect(view.dimensions[0].current).toBe('ultra');
    expect(view.dimensions[0].valueLabel).toBe('heteroAgent.modelSelector.mode.ultra');
    expect(view.ariaLabel).toBe('heteroAgent.modelSelector.mode.ariaLabel');
    expect(view.triggerLabel).toEqual({ text: 'heteroAgent.modelSelector.mode.ultra' });
  });

  it('shows Default config when Amp does not override its native mode', () => {
    expect(viewOf({ type: 'amp' }).triggerLabel).toEqual({
      text: 'heteroAgent.modelSelector.defaultConfig',
    });
  });

  it('shows the resolved model and effort labels', () => {
    const view = viewOf({ effort: 'high', model: 'opus', type: 'claude-code' });

    expect(view.dimensions[0].valueLabel).toBe('Opus');
    expect(view.dimensions[1].valueLabel).toBe('heteroAgent.modelSelector.reasoning.high');
  });

  it('prefers a contradicting arg over the persisted field, matching spawn behaviour', () => {
    const view = viewOf({ args: ['--model', 'haiku'], model: 'opus', type: 'claude-code' });

    expect(view.dimensions[0].valueLabel).toBe('Haiku');
  });

  it('renames codex low effort to Light', () => {
    const view = viewOf({ effort: 'low', model: 'gpt-5.4', type: 'codex' });

    expect(view.dimensions[0].valueLabel).toBe('heteroAgent.modelSelector.reasoning.light');
  });

  it('keeps the plain Low wording for claude-code', () => {
    const view = viewOf({ effort: 'low', model: 'opus', type: 'claude-code' });

    expect(view.dimensions[1].valueLabel).toBe('heteroAgent.modelSelector.reasoning.low');
  });

  it('flags fast speed so the trigger can badge it', () => {
    expect(viewOf({ model: 'gpt-5.6-sol', speed: 'fast', type: 'codex' }).isFastSpeed).toBe(true);
    expect(viewOf({ model: 'gpt-5.6-sol', type: 'codex' }).isFastSpeed).toBe(false);
  });

  it('keeps an unavailable saved tier visible for correction', () => {
    expect(viewOf({ model: 'gpt-5.3-codex-spark', speed: 'fast', type: 'codex' }).isFastSpeed).toBe(
      true,
    );
  });

  it('collapses the trigger to Default model when nothing is overridden', () => {
    expect(viewOf({ type: 'claude-code' }).triggerLabel).toEqual({
      text: 'heteroAgent.modelSelector.defaultModel',
    });
    expect(viewOf({ type: 'codex' }).triggerLabel).toEqual({
      text: 'heteroAgent.modelSelector.defaultModel',
    });
  });

  it('names both halves in the trigger once either is overridden', () => {
    expect(viewOf({ model: 'opus', type: 'claude-code' }).triggerLabel).toEqual({
      secondaryText: 'heteroAgent.modelSelector.defaultReasoning',
      text: 'Opus',
    });
  });

  it('shows the Codex catalog name alongside the configured effort', () => {
    const model = 'gpt-6.3-astra';
    const view = buildSelectorView({
      capability: selectorCapabilityOf('codex'),
      models: [{ id: model, label: 'GPT-6.3-Astra', modelId: model, providerId: 'codex' }],
      provider: { effort: 'medium', model, type: 'codex' },
      t,
    });

    expect(view.triggerLabel).toEqual({
      secondaryText: 'heteroAgent.modelSelector.reasoning.medium',
      text: 'GPT-6.3-Astra',
    });
  });

  it('keeps the effort in its own half so a long model name cannot truncate it', () => {
    expect(viewOf({ effort: 'xhigh', model: 'gpt-5.6-sol', type: 'codex' }).triggerLabel).toEqual({
      secondaryText: 'heteroAgent.modelSelector.reasoning.xhigh',
      text: 'GPT-5.6 Sol',
    });
  });
});

describe('value source on each dimension', () => {
  const provider = { effort: 'high', model: 'gpt-5.6-sol', speed: 'fast', type: 'codex' } as const;
  const sourcesOf = (options: Parameters<typeof buildSelectorView>[0]) => {
    const view = buildSelectorView(options);
    return {
      ...Object.fromEntries(view.dimensions.map((dimension) => [dimension.key, dimension.source])),
      model: view.modelSource,
    };
  };

  it('labels topic pins and inherited values separately inside a topic', () => {
    expect(
      sourcesOf({
        capability: selectorCapabilityOf('codex'),
        provider,
        t,
        topicPin: { model: 'gpt-5.6-sol', provider: 'codex', speed: 'fast' },
        topicScoped: true,
      }),
    ).toEqual({
      model: 'heteroAgent.modelSelector.source.topic',
      reasoning: 'heteroAgent.modelSelector.source.inherited',
      speed: 'heteroAgent.modelSelector.source.topic',
    });
  });

  it('does not credit the topic with a model pin the runtime ignored', () => {
    expect(
      sourcesOf({
        capability: selectorCapabilityOf('codex'),
        provider,
        t,
        topicPin: { model: 'opus', provider: 'claude-code' },
        topicScoped: true,
      }).model,
    ).toBe('heteroAgent.modelSelector.source.inherited');
  });

  it('leaves an unset speed to the CLI config instead of claiming Standard', () => {
    // The Agent sets no speed and the topic pins none, so no tier flag is sent
    // and `service_tier` in the Codex CLI config decides (it may well be fast).
    const speed = buildSelectorView({
      capability: selectorCapabilityOf('codex'),
      provider: { model: 'gpt-5.6-sol', type: 'codex' },
      t,
      topicPin: { model: 'gpt-5.6-sol', provider: 'codex' },
      topicScoped: true,
    }).dimensions.find((dimension) => dimension.key === 'speed');

    expect(speed).toMatchObject({
      current: 'default',
      source: 'heteroAgent.modelSelector.source.cli',
      valueLabel: 'heteroAgent.modelSelector.default',
    });
    expect(speed?.options[0]).toMatchObject({
      label: 'heteroAgent.modelSelector.default',
      value: 'default',
    });
  });

  it('labels every value as the Agent default before a topic exists', () => {
    expect(
      new Set(Object.values(sourcesOf({ capability: selectorCapabilityOf('codex'), provider, t }))),
    ).toEqual(new Set(['heteroAgent.modelSelector.source.agent']));
  });
});

describe('resolveModelSwitchSelection', () => {
  it.each(['max', 'ultra'] as const)('handles %s when switching to Astra', (effort) => {
    expect(
      resolveModelSwitchSelection({
        capability: capabilityOf('codex'),
        effort,
        speed: 'default',
        value: 'gpt-6-astra',
      }),
    ).toEqual(
      effort === 'max' ? { model: 'gpt-6-astra' } : { effort: 'default', model: 'gpt-6-astra' },
    );
  });

  it('resets a fast speed the newly picked codex model cannot serve', () => {
    expect(
      resolveModelSwitchSelection({
        capability: capabilityOf('codex'),
        speed: 'fast',
        models: [
          {
            id: 'gpt-5.4',
            modelId: 'gpt-5.4',
            providerId: 'codex',
            speedModes: ['normal', 'fast'],
          },
        ],
        value: 'gpt-5.3-codex-spark',
      }),
    ).toEqual({ model: 'gpt-5.3-codex-spark', speed: 'normal' });
  });

  it('keeps a fast speed the newly picked codex model still serves', () => {
    expect(
      resolveModelSwitchSelection({
        capability: capabilityOf('codex'),
        speed: 'fast',
        models: [
          {
            id: 'gpt-5.5',
            modelId: 'gpt-5.5',
            providerId: 'codex',
            speedModes: ['normal', 'fast'],
          },
        ],
        value: 'gpt-5.5',
      }),
    ).toEqual({ model: 'gpt-5.5' });
  });

  it('resets an effort level the newly picked codex model cannot serve', () => {
    expect(
      resolveModelSwitchSelection({
        capability: capabilityOf('codex'),
        effort: 'ultra',
        models: [
          {
            effortLevels: ['low', 'medium', 'high', 'xhigh'],
            id: 'gpt-5.4',
            modelId: 'gpt-5.4',
            providerId: 'codex',
          },
        ],
        speed: 'default',
        value: 'gpt-5.4',
      }),
    ).toEqual({ effort: 'default', model: 'gpt-5.4' });
  });

  it('never resets effort for providers whose levels do not depend on the model', () => {
    expect(
      resolveModelSwitchSelection({
        capability: capabilityOf('claude-code'),
        effort: 'max',
        speed: 'default',
        value: 'haiku',
      }),
    ).toEqual({ model: 'haiku' });
  });
});

describe('what a pick persists', () => {
  it('clears the contradicting claude-code arg', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['--verbose', '--model', 'haiku'],
      type: 'claude-code',
    };

    expect(
      applyHeteroSelection(
        provider,
        resolveModelSwitchSelection({
          capability: capabilityOf('claude-code'),
          speed: 'default',
          value: 'opus',
        }),
      ),
    ).toEqual({ args: ['--verbose'], model: 'opus' });
  });

  it('clears both codex model spellings', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['-m', 'gpt-5.5', '-c', 'model="gpt-5.4"'],
      type: 'codex',
    };

    expect(
      applyHeteroSelection(
        provider,
        resolveModelSwitchSelection({
          capability: capabilityOf('codex'),
          speed: 'default',
          value: 'gpt-5.6-sol',
        }),
      ),
    ).toEqual({ args: [], model: 'gpt-5.6-sol' });
  });

  it('clears the qoder reasoning-effort flag', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['--reasoning-effort', 'high', '-p'],
      type: 'qoder',
    };

    expect(applyHeteroSelection(provider, { effort: 'low' })).toEqual({
      args: ['-p'],
      effort: 'low',
    });
  });
});

describe('selector for a member of a shared Workspace Agent', () => {
  it('drops the Agent-level mode, leaving nothing to show for Amp', () => {
    expect(resolveSelectorShape({ type: 'amp' }, true, { member: true }).kind).toBe('none');
  });

  it('wraps a locked catalog model in the menu instead of opening the picker', () => {
    const shape = resolveSelectorShape({ type: 'cursor' }, true, { modelLocked: true });

    expect(shape.kind).toBe('menu');
  });

  it('shows a locked model as one disabled entry carrying the reason', () => {
    const view = buildSelectorView({
      capability: selectorCapabilityOf('codex'),
      modelLocked: 'fixed by the agent',
      provider: { model: 'gpt-5.6', type: 'codex' },
      t,
    });
    const model = view.dimensions.find((dimension) => dimension.key === 'model');

    expect(view.isCatalogModel).toBe(false);
    expect(model?.options).toEqual([
      { desc: 'fixed by the agent', disabled: true, label: expect.any(String), value: 'gpt-5.6' },
    ]);
    // Effort stays the member's to pick.
    expect(view.dimensions.some((dimension) => dimension.key === 'reasoning')).toBe(true);
  });
});

describe('selector under API auth', () => {
  const apiCodex: HeterogeneousProviderConfig = {
    apiConfig: { model: 'gpt-5.6-sol', providerId: 'openai' },
    authMode: 'api',
    type: 'codex',
  };

  it('leaves the bound model out of the menu for a member', () => {
    const shape = resolveSelectorShape(apiCodex, true, { member: true });

    expect(shape.kind).toBe('menu');
    expect(shape.kind === 'menu' && shape.capability.model).toBeUndefined();
  });

  it('shows nothing for a model-only runtime', () => {
    expect(resolveSelectorShape({ authMode: 'api', type: 'cursor' }, true).kind).toBe('none');
  });

  it('offers the reasoning levels of the bound API model', () => {
    const { model: _model, ...withoutModel } = selectorCapabilityOf('codex');
    const view = buildSelectorView({
      capability: withoutModel,
      provider: {
        apiConfig: { model: 'gpt-5.6-sol', providerId: 'openai' },
        authMode: 'api',
        type: 'codex',
      },
      t,
    });
    const reasoning = view.dimensions.find((dimension) => dimension.key === 'reasoning');

    expect(reasoning?.options.map((option) => option.value)).toContain('ultra');
  });
});
