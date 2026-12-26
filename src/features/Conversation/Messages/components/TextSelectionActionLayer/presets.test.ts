import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { getPresetPrompt, getSelectionPresets } from './presets';

const t = ((key: string, options?: Record<string, string>) =>
  options ? `${key} ${JSON.stringify(options)}` : key) as unknown as TFunction<'chat'>;

describe('getSelectionPresets', () => {
  it('offers Search only when the agent can search', () => {
    expect(getSelectionPresets(true)).toEqual(['explain', 'translate', 'search']);
    expect(getSelectionPresets(false)).toEqual(['explain', 'translate']);
  });
});

describe('getPresetPrompt', () => {
  it('translates into the reader’s interface language, named in that language', () => {
    expect(getPresetPrompt('translate', t, 'zh-CN')).toBe(
      'textSelection.presetPrompt.translate {"language":"中文（中国）"}',
    );
    expect(getPresetPrompt('translate', t, 'en-US')).toBe(
      'textSelection.presetPrompt.translate {"language":"American English"}',
    );
  });

  it('falls back to the raw code for a language Intl cannot name', () => {
    expect(getPresetPrompt('translate', t, 'not a locale')).toBe(
      'textSelection.presetPrompt.translate {"language":"not a locale"}',
    );
  });

  it('asks to explain or search without extra options', () => {
    expect(getPresetPrompt('explain', t, 'en-US')).toBe('textSelection.presetPrompt.explain');
    expect(getPresetPrompt('search', t, 'en-US')).toBe('textSelection.presetPrompt.search');
  });
});
