import { describe, expect, it } from 'vitest';

import allModels from './glmCodingPlan';

describe('glmCodingPlan model cards', () => {
  const findModel = (id: string) => allModels.find((model) => model.id === id);

  it.each(['glm-5.4', 'glm-5.3', 'glm-5.3-flash'])(
    '%s uses the documented reasoning effort levels without extendParams',
    (id) => {
      const card = findModel(id);

      expect(card).toBeDefined();
      expect(card?.settings?.reasoningEffort).toEqual({
        controlsThinking: true,
        default: 'max',
        levels: ['low', 'high', 'max'],
      });
      expect(card?.settings?.extendParams).toBeUndefined();
    },
  );

  it.each([
    ['glm-5.4', true],
    ['glm-5.3-flash', true],
    ['glm-5.3', false],
  ] as const)('%s vision/video support is %s', (id, supported) => {
    const card = findModel(id);

    expect(Boolean(card?.abilities?.vision)).toBe(supported);
    expect(Boolean(card?.abilities?.video)).toBe(supported);
  });

  it.each(['glm-5.4', 'glm-5.3', 'glm-5.3-flash'])('%s is not official', (id) => {
    expect(findModel(id)?.isOfficial).toBeFalsy();
  });
});
