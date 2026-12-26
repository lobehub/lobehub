import { afterEach, describe, expect, it, vi } from 'vitest';

import { getDefaultPasskeyName } from './passkey';

const stubUserAgent = (userAgent: string) => vi.stubGlobal('navigator', { userAgent });

describe('getDefaultPasskeyName', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [
      'Chrome · macOS',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
    ],
    [
      'Edge · Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
    ],
    [
      'Mobile Safari · iOS',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    ],
    ['', 'something unknown'],
  ])('names a passkey "%s"', (name, userAgent) => {
    stubUserAgent(userAgent);

    expect(getDefaultPasskeyName()).toBe(name);
  });
});
