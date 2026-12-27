import { describe, expect, it } from 'vitest';

import { allModels } from '../aiModels/anthropic';
import Anthropic from './anthropic';

describe('Anthropic credential check model', () => {
  it('uses Claude Haiku 5.5 for the default connection check', () => {
    expect(allModels.find((model) => model.id === Anthropic.checkModel)).toMatchObject({
      enabled: true,
      id: 'claude-haiku-5-5',
      type: 'chat',
    });
  });
});
