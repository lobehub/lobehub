import { describe, expect, it } from 'vitest';

import orvadoModels from '../aiModels/orvado';
import { getDefaultModelProviderList, getProviderDisplayName } from './index';
import Orvado from './orvado';

describe('Orvado provider', () => {
  it('is registered in the default provider list', () => {
    const ids = getDefaultModelProviderList().map((provider) => provider.id);

    expect(ids).toContain('orvado');
    expect(getProviderDisplayName('orvado')).toBe('Orvado');
  });

  it('checks the connection with a bundled chat model', () => {
    const chatIds = orvadoModels.filter((model) => model.type === 'chat').map((model) => model.id);

    expect(chatIds).toContain(Orvado.checkModel);
  });
});
