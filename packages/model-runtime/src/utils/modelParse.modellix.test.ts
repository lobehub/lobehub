import { expect, it } from 'vitest';

import { MODEL_LIST_CONFIGS, processModelList, processMultiProviderModelList } from './modelParse';

it('only uses a Modellix card when that provider owns the lookup', async () => {
  // The bundled catalog has this exact ID only under Modellix.
  const id = 'tencent/hy4';
  const remote = [{ id }];
  for (const [card] of [
    await processMultiProviderModelList(remote, 'newapi'),
    await processModelList(remote, MODEL_LIST_CONFIGS.openai, 'newapi'),
    await processModelList(remote, MODEL_LIST_CONFIGS.openai),
  ])
    expect(card.contextWindowTokens).not.toBe(1_048_576);

  for (const [card] of [
    await processMultiProviderModelList(remote, 'modellix'),
    await processModelList(remote, MODEL_LIST_CONFIGS.openai, 'modellix'),
  ])
    expect(card).toMatchObject({ contextWindowTokens: 1_048_576, displayName: 'Hy4' });
});
