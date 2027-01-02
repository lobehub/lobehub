import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useModelTabs } from './index';

const { models, translation } = vi.hoisted(() => ({
  models: [{ type: 'chat' }, { type: 'image' }],
  translation: { t: (key: string) => key },
}));

vi.mock('@/store/aiInfra', () => ({
  aiModelSelectors: {},
  useAiInfraStore: () => models,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => translation,
}));

describe('useModelTabs', () => {
  it('refreshes labels when translations arrive without a change in model counts', () => {
    const { result, rerender } = renderHook(() => useModelTabs());
    expect(result.current[0].label).toBe('providerModels.tabs.all (2)');

    translation.t = (key) => {
      const labels: Record<string, string> = {
        'providerModels.tabs.all': 'All',
        'providerModels.tabs.chat': 'Chat',
        'providerModels.tabs.image': 'Image',
      };
      return labels[key] ?? key;
    };
    rerender();

    expect(result.current.map(({ label }) => label)).toEqual(['All (2)', 'Chat (1)', 'Image (1)']);
  });
});
