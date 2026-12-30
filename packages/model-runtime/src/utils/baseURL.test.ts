import urlJoin from 'url-join';
import { describe, expect, it } from 'vitest';

import { joinBaseURL, rewriteBaseURLPath, stripBaseURLPath } from './baseURL';

const VERSION = /\/v\d+[a-z]*\/?$/;

describe('stripBaseURLPath', () => {
  it.each([
    ['https://user.test/v1', 'https://user.test'],
    ['https://user.test:8080/api/v1beta/', 'https://user.test:8080/api'],
    ['https://user.test/api', 'https://user.test/api'],
    ['https://user.test', 'https://user.test'],
    // A host is not a path, whatever it looks like.
    ['https://v1', 'https://v1'],
    ['https://v1/v1', 'https://v1'],
    ['', ''],
    ['/proxy/v1', '/proxy'],
  ])('%s becomes %s', (baseURL, stripped) => {
    expect(stripBaseURLPath(baseURL, VERSION)).toBe(stripped);
  });
});

describe('joinBaseURL', () => {
  it.each([
    'https://user.test',
    'https://user.test/',
    'https://user.test:8080/api',
    'https://user.test/api//',
    'https://user.test/api?key=1',
    'https://user:word@user.test/api/',
  ])('joins like url-join: %s', (baseURL) => {
    expect(joinBaseURL(baseURL, '/v1')).toBe(urlJoin(baseURL, '/v1'));
  });

  it('keeps the slash after the host', () => {
    expect(joinBaseURL('https://user.test/&x', '/v1')).toBe('https://user.test/&x/v1');
    expect(joinBaseURL('https://user.test', '&x')).toBe('https://user.test/&x');
  });
});

describe('rewriteBaseURLPath', () => {
  it('separates the host from whatever the path becomes', () => {
    const path = (next: string) => rewriteBaseURLPath('https://user.test/old', () => next);

    expect(path('.example')).toBe('https://user.test/.example');
    expect(path('/new')).toBe('https://user.test/new');
    expect(path('?key=1')).toBe('https://user.test?key=1');
    expect(path('')).toBe('https://user.test');
  });

  it('gives only the path to the rewrite', () => {
    let given: string | undefined;
    rewriteBaseURLPath('https://user.test:81/a/b?c#d', (path) => (given = path));

    expect(given).toBe('/a/b?c#d');
  });
});
