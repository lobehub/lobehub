import { describe, expect, it } from 'vitest';

import { restartAuthorizationUrl, resumeLocation } from './restartAuthorization';

const directUrl = 'https://id.example.com';

describe('resumeLocation', () => {
  it('stays on the origin the browser is on', () => {
    expect(resumeLocation('https://internal.example.com/oidc/auth/uid?a=1#b', {})).toBe(
      '/oidc/auth/uid?a=1#b',
    );
  });

  it("goes back to the OIDC service's own domain", () => {
    const resume = `${directUrl}/auth/uid?answer=secret`;
    expect(resumeLocation(resume, { directUrl })).toBe(resume);
  });
});

describe('restartAuthorizationUrl', () => {
  const params = { client_id: 'app', max_age: 5, resource: ['a', 'b'], state: undefined };

  it('repeats the request where it was made', () => {
    const query = 'client_id=app&resource=a&resource=b';
    expect(restartAuthorizationUrl({ params })).toBe(`/oidc/auth?${query}`);
    expect(restartAuthorizationUrl({ directUrl, params })).toBe(`${directUrl}/auth?${query}`);
  });
});
