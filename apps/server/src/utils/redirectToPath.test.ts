import { describe, expect, it } from 'vitest';

import { redirectToPath } from './redirectToPath';

describe('redirectToPath', () => {
  it('sends a relative Location with the query and fragment', () => {
    const response = redirectToPath('/signin?callbackUrl=%2Fsettings#top');

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/signin?callbackUrl=%2Fsettings#top');
  });

  it('keeps only the path of a URL object, whatever origin it was built on', () => {
    const target = new URL('/settings/integrations/github?installed=ok', 'http://0.0.0.0:3210');

    expect(redirectToPath(target, 303).headers.get('location')).toBe(
      '/settings/integrations/github?installed=ok',
    );
    expect(redirectToPath(target, 303).status).toBe(303);
  });

  it('cannot leave the site', () => {
    expect(redirectToPath('https://attacker.example/x?y=1').headers.get('location')).toBe('/x?y=1');
    expect(redirectToPath('//attacker.example/x').headers.get('location')).toBe('/x');
    expect(redirectToPath('http://localhost//attacker.example/x').headers.get('location')).toBe(
      '/attacker.example/x',
    );
  });
});
