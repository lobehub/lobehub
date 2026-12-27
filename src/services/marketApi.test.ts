import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { marketApiService } from './marketApi';

describe('MarketApiService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('encodes a skill identifier exactly once when downloading its package', async () => {
    const zip = zipSync({ 'skill/README.md': strToU8('hello') });
    const fetchMock = vi.fn().mockResolvedValue(new Response(zip));
    vi.stubGlobal('fetch', fetchMock);

    await marketApiService.getSkillPackageFiles('owner/skill');

    expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe(
      '/api/v1/skills/owner%2Fskill/download',
    );
  });
});
