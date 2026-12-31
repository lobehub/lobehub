import { describe, expect, it } from 'vitest';

import { buildAuthMeta } from './seo';

const findRobots = (meta: ReturnType<typeof buildAuthMeta>) =>
  meta.find((entry) => 'name' in entry && entry.name === 'robots');

describe('buildAuthMeta', () => {
  it.each(['/signin', '/signin/', '/signup', '/signup/', '/signin/lobot', '/verify-email', '/'])(
    'emits noindex, nofollow for %s',
    (pathname) => {
      const meta = buildAuthMeta('en-US', pathname);

      expect(findRobots(meta)).toEqual({ content: 'noindex, nofollow', name: 'robots' });
    },
  );

  it('keeps localized robots noindex and canonical link on /signin and /signup', () => {
    const signInMeta = buildAuthMeta('zh-CN', '/signin');
    const signUpMeta = buildAuthMeta('en-US', '/signup');

    expect(findRobots(signInMeta)).toEqual({ content: 'noindex, nofollow', name: 'robots' });
    expect(findRobots(signUpMeta)).toEqual({ content: 'noindex, nofollow', name: 'robots' });
    expect(signInMeta).toContainEqual(
      expect.objectContaining({ rel: 'canonical', tagName: 'link' }),
    );
    expect(signUpMeta).toContainEqual(
      expect.objectContaining({ rel: 'canonical', tagName: 'link' }),
    );
  });
});
