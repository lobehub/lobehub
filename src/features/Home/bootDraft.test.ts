import { describe, expect, it } from 'vitest';

import { isHomePathname } from './bootDraft';

describe('isHomePathname', () => {
  it.each(['/', '/acme', '/acme/'])('treats %s as Home', (pathname) => {
    expect(isHomePathname(pathname)).toBe(true);
  });

  it.each(['/acme/agent', '/settings', '/agent', '/acme/topic/1'])(
    'leaves %s to its own route',
    (pathname) => {
      expect(isHomePathname(pathname)).toBe(false);
    },
  );
});
