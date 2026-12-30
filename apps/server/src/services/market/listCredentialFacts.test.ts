// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { listCredentialFacts } from './listCredentialFacts';

describe('listCredentialFacts', () => {
  it('never shows an agent a Mac unlock password', async () => {
    const list = vi.fn(async () => ({
      data: [
        { key: 'github-token-x7k2m9', name: 'GitHub' },
        { key: 'lobehub-device-unlock-mac-1', name: 'Mac login password · Mac Studio' },
      ],
    }));
    const facts = await listCredentialFacts({ creds: { list } } as any);
    expect(facts.map((fact) => fact.key)).toEqual(['github-token-x7k2m9']);
  });
});
