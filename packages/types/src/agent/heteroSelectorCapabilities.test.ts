import { describe, expect, it } from 'vitest';

import type { HeterogeneousProviderConfig } from './agencyConfig';
import { buildHeteroSpawnArgs } from './agencyConfig';
import {
  applyHeteroSelection,
  buildHeteroExecArgs,
  getHeteroSelectorCapability,
  HETEROGENEOUS_AGENT_DEFAULT_SELECTION,
  isCodexServerDefaultCustomModel,
  isHeteroSelectorAvailable,
  parseModelTuple,
} from './heteroSelectorCapabilities';

describe('selector availability', () => {
  it('offers an ACP model selector for DeepSeek Harness and preserves tuple selections', () => {
    const value = '["gateway","deepseek-v4-pro"]';
    const capability = getHeteroSelectorCapability('deepseek-harness');

    expect(isHeteroSelectorAvailable('deepseek-harness')).toBe(true);
    expect(capability?.model?.source).toBe('catalog');
    expect(capability?.model?.encodings).toEqual([]);
    expect(capability?.model?.resolve({ model: value })).toBe(value);
    expect(applyHeteroSelection({ type: 'deepseek-harness' }, { model: value })).toMatchObject({
      model: value,
    });
  });

  it('derives the selectable provider set from any registered dimension', () => {
    expect(isHeteroSelectorAvailable('amp')).toBe(true);
    expect(isHeteroSelectorAvailable('claude-code')).toBe(true);
    expect(isHeteroSelectorAvailable('codebuddy')).toBe(true);
    expect(isHeteroSelectorAvailable('codex')).toBe(true);
    expect(isHeteroSelectorAvailable('copilot')).toBe(true);
    expect(isHeteroSelectorAvailable('cursor')).toBe(true);
    expect(isHeteroSelectorAvailable('droid')).toBe(true);
    expect(isHeteroSelectorAvailable('devin')).toBe(true);
    expect(isHeteroSelectorAvailable('grok-build')).toBe(true);
    expect(isHeteroSelectorAvailable('kimi-code')).toBe(true);
    expect(isHeteroSelectorAvailable('opencode')).toBe(true);
    expect(isHeteroSelectorAvailable('pi')).toBe(true);
    expect(isHeteroSelectorAvailable('qoder')).toBe(true);
    expect(isHeteroSelectorAvailable('trae')).toBe(true);

    expect(isHeteroSelectorAvailable('openclaw')).toBe(false);
    expect(isHeteroSelectorAvailable(undefined)).toBe(false);
  });

  it('exposes the Copilot catalog and reasoning levels', () => {
    expect(getHeteroSelectorCapability('copilot')?.model?.source).toBe('catalog');
    expect(getHeteroSelectorCapability('copilot')?.effort?.levels('')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
  });

  it('recognizes supported non-OpenAI Codex relay models', () => {
    expect(isCodexServerDefaultCustomModel('deepseek-v4-pro')).toBe(true);
    expect(isCodexServerDefaultCustomModel('kimi-k2.6')).toBe(false);
  });

  it('reports codex effort levels per model', () => {
    const levels = getHeteroSelectorCapability('codex')?.effort?.levels;

    expect(levels?.('gpt-5.6-sol')).toContain('ultra');
    expect(levels?.('gpt-5.6-luna')).toContain('max');
    expect(levels?.('gpt-5.6-luna')).not.toContain('ultra');
    expect(levels?.('gpt-5.4', [])).not.toContain('max');
  });

  it('takes codex effort levels from the device catalog, including persistent', () => {
    const levels = getHeteroSelectorCapability('codex')?.effort?.levels;
    const catalog = [
      {
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] as const,
        id: 'gpt-6.3-astra',
        isDefault: true,
        modelId: 'gpt-6.3-astra',
        providerId: 'codex',
      },
      {
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const,
        id: 'gpt-6.1-sol',
        modelId: 'gpt-6.1-sol',
        providerId: 'codex',
      },
    ];

    expect(levels?.('gpt-6.1-sol', catalog)).toContain('max');
    expect(levels?.('gpt-6.1-sol', catalog)).not.toContain('persistent');
    expect(levels?.('default', catalog)).toContain('persistent');
  });

  it('keeps a saved codex effort on a model the static table does not know', () => {
    const levels = getHeteroSelectorCapability('codex')?.effort?.levels;

    expect(levels?.('gpt-6.1-sol')).toContain('max');
    expect(levels?.('gpt-6.3-astra')).toContain('persistent');
  });
});

describe('applyHeteroSelection', () => {
  it('passes the selection through untouched for providers with no selector', () => {
    expect(
      applyHeteroSelection({ args: ['--model', 'x'], type: 'openclaw' }, { model: 'y' }),
    ).toEqual({ model: 'y' });
  });

  it('clears both Kimi Code model spellings before applying a catalog selection', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['-m', 'kimi-code/k3', '--verbose'],
      type: 'kimi-code',
    };
    const patch = applyHeteroSelection(provider, { model: 'kimi-code/k3-256k' });

    expect(patch).toEqual({ args: ['--verbose'], model: 'kimi-code/k3-256k' });
    expect(buildHeteroSpawnArgs({ ...provider, ...patch })).toEqual([
      '--verbose',
      '--model',
      'kimi-code/k3-256k',
    ]);
  });

  it('leaves args alone when the provider is unknown', () => {
    expect(applyHeteroSelection(undefined, { model: 'y' })).toEqual({ model: 'y' });
  });

  it('clears the claude-code model flag without touching unrelated args', () => {
    expect(
      applyHeteroSelection(
        { args: ['--verbose', '--model', 'sonnet', '--foo=bar'], type: 'claude-code' },
        { model: 'opus' },
      ),
    ).toEqual({ args: ['--verbose', '--foo=bar'], model: 'opus' });
  });

  it('clears a hand-authored Amp mode before applying a structured selection', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['--mode', 'low', '--dangerously-allow-all'],
      type: 'amp',
    };
    const patch = applyHeteroSelection(provider, { mode: 'high' });

    expect(patch).toEqual({ args: ['--dangerously-allow-all'], mode: 'high' });
    expect(buildHeteroSpawnArgs({ ...provider, ...patch })).toEqual([
      '--dangerously-allow-all',
      '--mode',
      'high',
    ]);
  });

  it('clears the claude-code effort flag in its joined spelling', () => {
    expect(
      applyHeteroSelection(
        { args: ['--effort=high', '-p'], type: 'claude-code' },
        { effort: 'low' },
      ),
    ).toEqual({ args: ['-p'], effort: 'low' });
  });

  it('clears CodeBuddy model and effort flags before applying a selection', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['--model', 'old', '--effort=high', '--verbose'],
      type: 'codebuddy',
    };
    const patch = applyHeteroSelection(provider, { effort: 'low', model: 'gpt-5.4' });

    expect(patch).toEqual({ args: ['--verbose'], effort: 'low', model: 'gpt-5.4' });
    expect(buildHeteroSpawnArgs({ ...provider, ...patch })).toEqual([
      '--verbose',
      '--model',
      'gpt-5.4',
      '--effort',
      'low',
    ]);
  });

  it('clears a hand-authored Cursor model before applying a catalog selection', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['--mode', 'plan', '--model=old-model'],
      type: 'cursor',
    };
    const patch = applyHeteroSelection(provider, { model: 'claude-sonnet-4-6-thinking' });

    expect(patch).toEqual({
      args: ['--mode', 'plan'],
      model: 'claude-sonnet-4-6-thinking',
    });
    expect(buildHeteroSpawnArgs({ ...provider, ...patch })).toEqual([
      '--mode',
      'plan',
      '--model',
      'claude-sonnet-4-6-thinking',
    ]);
  });

  it('clears a hand-authored Devin model before applying a catalog selection', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['--agent-type', 'coding', '--model=old-model'],
      type: 'devin',
    };
    const patch = applyHeteroSelection(provider, { model: 'claude-sonnet-4-6-thinking' });

    expect(patch).toEqual({
      args: ['--agent-type', 'coding'],
      model: 'claude-sonnet-4-6-thinking',
    });
    expect(buildHeteroSpawnArgs({ ...provider, ...patch })).toEqual([
      '--agent-type',
      'coding',
      '--model',
      'claude-sonnet-4-6-thinking',
    ]);
  });

  it('clears Grok Build model and effort flags before applying a selection', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['-m', 'old-model', '--reasoning-effort=low', '--no-subagents'],
      type: 'grok-build',
    };
    const patch = applyHeteroSelection(provider, { effort: 'xhigh', model: 'grok-4.6' });

    expect(patch).toEqual({
      args: ['--no-subagents'],
      effort: 'xhigh',
      model: 'grok-4.6',
    });
    expect(buildHeteroSpawnArgs({ ...provider, ...patch })).toEqual([
      '--no-subagents',
      '--model',
      'grok-4.6',
      '--effort',
      'xhigh',
    ]);
  });

  it('clears both codex model spellings at once', () => {
    expect(
      applyHeteroSelection(
        { args: ['-m', 'gpt-5.5', '-c', 'model="gpt-5.4"', '--sandbox', 'danger'], type: 'codex' },
        { model: 'gpt-5.6-sol' },
      ),
    ).toEqual({ args: ['--sandbox', 'danger'], model: 'gpt-5.6-sol' });
  });

  it('clears the codex effort config key but keeps other config overrides', () => {
    expect(
      applyHeteroSelection(
        {
          args: ['-c', 'model_reasoning_effort="high"', '-c', 'sandbox_mode="read-only"'],
          type: 'codex',
        },
        { effort: 'low' },
      ),
    ).toEqual({ args: ['-c', 'sandbox_mode="read-only"'], effort: 'low' });
  });

  it('clears the codex service tier in the joined --config spelling', () => {
    expect(
      applyHeteroSelection(
        { args: ['--config=service_tier="priority"', '--full-auto'], type: 'codex' },
        { speed: HETEROGENEOUS_AGENT_DEFAULT_SELECTION },
      ),
    ).toEqual({ args: ['--full-auto'], speed: HETEROGENEOUS_AGENT_DEFAULT_SELECTION });
  });

  it('clears every dimension named in a combined patch', () => {
    expect(
      applyHeteroSelection(
        {
          args: [
            '--model',
            'gpt-5.5',
            '-c',
            'model_reasoning_effort="max"',
            '-c',
            'service_tier="fast"',
          ],
          type: 'codex',
        },
        { effort: HETEROGENEOUS_AGENT_DEFAULT_SELECTION, model: 'gpt-5.4', speed: 'default' },
      ),
    ).toEqual({
      args: [],
      effort: HETEROGENEOUS_AGENT_DEFAULT_SELECTION,
      model: 'gpt-5.4',
      speed: 'default',
    });
  });

  it('clears the qoder reasoning-effort flag', () => {
    expect(
      applyHeteroSelection(
        { args: ['--reasoning-effort', 'high', '-p'], type: 'qoder' },
        { effort: 'low' },
      ),
    ).toEqual({ args: ['-p'], effort: 'low' });
  });

  it('clears pi provider alongside the model so a stale half cannot survive', () => {
    expect(
      applyHeteroSelection(
        { args: ['--provider', 'anthropic', '--model', 'old'], type: 'pi' },
        { model: 'openai/gpt-5' },
      ),
    ).toEqual({ args: [], model: 'openai/gpt-5' });
  });

  it('ignores dimensions the provider does not expose', () => {
    expect(
      applyHeteroSelection({ args: ['--model', 'x'], type: 'qoder' }, { speed: 'fast' }),
    ).toEqual({ speed: 'fast' });
  });

  it('returns undefined args when the provider had none', () => {
    expect(applyHeteroSelection({ type: 'codex' }, { model: 'gpt-5.4' })).toEqual({
      args: undefined,
      model: 'gpt-5.4',
    });
  });

  it('makes the selection observable to the spawn args builder', () => {
    const stale: HeterogeneousProviderConfig = {
      args: ['--model', 'sonnet'],
      model: 'sonnet',
      type: 'claude-code',
    };

    expect(buildHeteroSpawnArgs({ ...stale, model: 'opus' })).toEqual(['--model', 'sonnet']);

    const patched = { ...stale, ...applyHeteroSelection(stale, { model: 'opus' }) };

    expect(buildHeteroSpawnArgs(patched)).toEqual(['--model', 'opus']);
  });
});

describe('DeepSeek Harness exec args', () => {
  it('forwards the persisted tuple to lh hetero exec without native spawn args', () => {
    const provider: HeterogeneousProviderConfig = {
      args: ['--config', '/tmp/dsh.yml'],
      model: '["deepseek-account","deepseek-flash"]',
      type: 'deepseek-harness',
    };

    // The runtime selects the model through ACP, so the desktop spawn keeps the
    // user's own args and passes the tuple as `initialModel` instead.
    expect(buildHeteroSpawnArgs(provider)).toEqual(['--config', '/tmp/dsh.yml']);
    expect(buildHeteroExecArgs(provider)).toEqual([
      '--agent-arg=--config',
      '--agent-arg=/tmp/dsh.yml',
      '--model',
      '["deepseek-account","deepseek-flash"]',
    ]);
  });
});

describe('parseModelTuple', () => {
  it('decodes the provider and model halves', () => {
    expect(parseModelTuple('["deepseek-account","deepseek-v4-pro"]')).toEqual({
      modelId: 'deepseek-v4-pro',
      providerId: 'deepseek-account',
    });
  });

  it('returns undefined for opaque and malformed values', () => {
    expect(parseModelTuple('deepseek-v4-pro')).toBeUndefined();
    expect(parseModelTuple('["deepseek-account"]')).toBeUndefined();
    expect(parseModelTuple('["deepseek-account",42]')).toBeUndefined();
    expect(parseModelTuple('[not json')).toBeUndefined();
  });
});
