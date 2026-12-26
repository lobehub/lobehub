import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { resolveServerRoot } from './serverRoot';

describe('resolveServerRoot', () => {
  it('defaults to the repository that holds the server sources', () => {
    expect(resolveServerRoot({}, '/repo/lobehub')).toBe('/repo/lobehub');
  });

  it('uses LOBE_SERVER_ROOT, resolved against the working directory, when a host app sets it', () => {
    expect(resolveServerRoot({ LOBE_SERVER_ROOT: '/srv/app' }, '/repo/lobehub')).toBe('/srv/app');
    expect(resolveServerRoot({ LOBE_SERVER_ROOT: '.' }, '/repo/lobehub')).toBe(path.resolve('.'));
  });
});
