import { describe, expect, it } from 'vitest';

import clodModels from '../aiModels/clod';
import type { AIChatModelCard, AIEmbeddingModelCard } from '../types/aiModel';
import CLoD from './clod';
import { getDefaultModelProviderList, isProviderDisableBrowserRequest } from './index';

describe('CLōD provider', () => {
  it('is registered in the default model provider list next to the other aggregators', () => {
    const list = getDefaultModelProviderList();
    const index = list.findIndex((item) => item.id === 'clod');

    expect(list[index]).toEqual(CLoD);
    expect(list[index - 1]?.id).toBe('openrouter');
  });

  it('checks the connection with a bundled chat model', () => {
    expect(
      (clodModels.find((model) => model.id === CLoD.checkModel) as AIChatModelCard | undefined)
        ?.type,
    ).toBe('chat');
  });

  it('disables browser requests because the API does not allow cross-origin browser calls', () => {
    expect(isProviderDisableBrowserRequest('clod')).toBe(true);
  });

  it('bundles the chat and embedding models with USD token pricing and a context window', () => {
    expect(clodModels.filter((model) => model.type === 'chat')).toHaveLength(28);
    expect(clodModels.filter((model) => model.type === 'embedding')).toHaveLength(2);

    for (const model of clodModels as (AIChatModelCard | AIEmbeddingModelCard)[]) {
      expect(['chat', 'embedding']).toContain(model.type);
      expect(model.id.startsWith('clod/')).toBe(true);
      expect(model.contextWindowTokens).toBeGreaterThan(0);
      expect(model.pricing?.currency).toBe('USD');
      expect(model.pricing?.units.map((u) => u.name)).toContain('textInput');
    }
  });
});
