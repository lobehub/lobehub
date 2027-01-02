import { describe, expect, it } from 'vitest';

import orvadoModels, { orvadoChatModels, orvadoImageModels } from './orvado';

describe('Orvado bundled catalog', () => {
  it('bundles chat and image models without duplicate ids', () => {
    expect(orvadoChatModels.length).toBeGreaterThan(0);
    expect(orvadoImageModels.length).toBeGreaterThan(0);
    expect(orvadoModels).toHaveLength(orvadoChatModels.length + orvadoImageModels.length);

    const ids = orvadoModels.map((model) => model.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('does not mark gateway-resold models as official', () => {
    expect(orvadoModels.filter((model) => 'isOfficial' in model)).toEqual([]);
  });
});
