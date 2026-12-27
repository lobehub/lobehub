import { describe, expect, it } from 'vitest';

import { legacySandboxStoragePath } from './sandboxStoragePath';

describe('legacySandboxStoragePath', () => {
  it.each([
    ['/settings/drive', '/resource/drive'],
    ['/settings/drive/', '/resource/drive'],
    ['/acme/settings/drive', '/acme/resource/drive'],
  ])('%s → %s', (from, to) => {
    expect(legacySandboxStoragePath(from)).toBe(to);
  });
});
