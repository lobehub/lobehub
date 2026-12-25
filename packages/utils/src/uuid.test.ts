import { afterEach, describe, expect, it, vi } from 'vitest';

import { uuid } from './uuid';

describe('uuid', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('should generate a v4 id through getRandomValues when crypto.randomUUID is unavailable', () => {
    const getRandomValues = vi.fn((array: Uint8Array) => {
      for (let i = 0; i < array.length; i++) array[i] = (i * 37 + 11) & 0xff;

      return array;
    });

    vi.stubGlobal('crypto', { getRandomValues });

    const id = uuid();

    expect(getRandomValues).toHaveBeenCalled();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});