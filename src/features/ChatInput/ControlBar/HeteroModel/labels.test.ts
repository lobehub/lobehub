import { describe, expect, it } from 'vitest';

import { getModelLabel, getModelOptionDescription, getTriggerLabel } from './labels';

describe('getModelLabel', () => {
  it('shows the model half of a persisted provider/model tuple', () => {
    expect(getModelLabel('["deepseek-official","deepseek-v4-flash"]', 'Default')).toBe(
      'deepseek-v4-flash',
    );
    expect(getModelLabel('["gateway","deepseek-v4-pro"]', 'Default')).toBe('deepseek-v4-pro');
  });

  it('keeps plain ids and the default sentinel unchanged', () => {
    expect(getModelLabel('default', 'Default')).toBe('Default');
    expect(getModelLabel('some-plain-model', 'Default')).toBe('some-plain-model');
    expect(getModelLabel('gpt-5.5', 'Default')).toBe('GPT-5.5');
    expect(getModelLabel('claude-opus-4-1', 'Default')).toBe('Opus 4.1');
  });

  it('falls back to the raw value when the tuple is malformed', () => {
    expect(getModelLabel('["only-one-element"]', 'Default')).toBe('["only-one-element"]');
    expect(getModelLabel('[not json', 'Default')).toBe('[not json');
  });
});

describe('getModelOptionDescription', () => {
  it('renders a provider/model tuple as provider/model', () => {
    expect(getModelOptionDescription('["deepseek-official","deepseek-v4-flash"]')).toBe(
      'deepseek-official/deepseek-v4-flash',
    );
  });

  it('leaves plain ids and malformed tuples untouched', () => {
    expect(getModelOptionDescription('deepseek-v4-flash')).toBe('deepseek-v4-flash');
    expect(getModelOptionDescription('["only-one-element"]')).toBe('["only-one-element"]');
  });
});

describe('getTriggerLabel', () => {
  const base = {
    defaultModelLabel: 'Default model',
    defaultReasoningLabel: 'Default effort',
  };

  it('shows Default model when neither model nor effort is overridden', () => {
    expect(
      getTriggerLabel({
        ...base,
        effort: 'default',
        effortLabel: 'Default',
        model: 'default',
        modelLabel: 'Default',
      }),
    ).toEqual({ text: 'Default model' });
  });

  it('shows Default model when the provider has no effort dimension and uses the default model', () => {
    expect(
      getTriggerLabel({
        ...base,
        model: 'default',
        modelLabel: 'Default',
      }),
    ).toEqual({ text: 'Default model' });
  });

  it('keeps both halves when either model or effort is overridden', () => {
    expect(
      getTriggerLabel({
        ...base,
        effort: 'high',
        effortLabel: 'High',
        model: 'default',
        modelLabel: 'Default',
      }),
    ).toEqual({ secondaryText: 'High', text: 'Default model' });

    expect(
      getTriggerLabel({
        ...base,
        effort: 'default',
        effortLabel: 'Default',
        model: 'opus',
        modelLabel: 'Opus',
      }),
    ).toEqual({ secondaryText: 'Default effort', text: 'Opus' });
  });
});
