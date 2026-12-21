import { describe, expect, it } from 'vitest';

import { resolvePageRoute } from './resolvePageRoute';

const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';

const resolve = (path: string, init: Record<string, string> = {}) =>
  resolvePageRoute(new URL(`http://localhost:3210${path}`), new Headers(init));

describe('resolvePageRoute', () => {
  it('routes auth pages to the auth SPA with the requested locale', () => {
    expect(resolve('/signin?hl=ja-JP')).toMatchObject({ app: 'auth', locale: 'ja-JP' });
  });

  it.each(['/signin?hl=../../api/dev/x', '/signin?hl=..%2F..%2Fapi%2Fdev%2Fx'])(
    'falls back to en-US for a traversal locale %s',
    (path) => {
      expect(resolve(path)).toMatchObject({ app: 'auth', locale: 'en-US' });
    },
  );

  it('does not treat workspace slugs beginning with an auth route as auth pages', () => {
    expect(resolve('/oauth-preview-e2e-20260716/settings/oauth-apps').app).toBe('main');
  });

  it('routes verify through Workbench for every user agent', () => {
    expect(resolve('/verify/run-1').app).toBe('workbench');
    expect(resolve('/verify/run-1', { 'user-agent': MOBILE_USER_AGENT }).app).toBe('workbench');
  });

  it('keeps acceptance on the main SPA', () => {
    expect(resolve('/acceptance/acceptance-1').app).toBe('main');
    expect(resolve('/acceptance/acceptance-1', { 'user-agent': MOBILE_USER_AGENT }).app).toBe(
      'main',
    );
  });

  it('sends a mobile agent document to Workbench and keeps the docs index in the main SPA', () => {
    const mobile = { 'user-agent': MOBILE_USER_AGENT };
    expect(resolve('/agent/agt_1/docs/doc_1', mobile).app).toBe('workbench');
    expect(resolve('/agent/agt_1/docs', mobile)).toMatchObject({ app: 'main', isMobile: true });
    expect(resolve('/agent/agt_1/docs/doc_1').app).toBe('main');
  });

  it('routes share pages through the Share SPA and leaves look-alike paths in the main SPA', () => {
    expect(resolve('/share/t/topic-1', { 'user-agent': MOBILE_USER_AGENT }).app).toBe('share');
    expect(resolve('/share/page/docs_1').app).toBe('share');
    expect(resolve('/share/artifact/42').app).toBe('share');
    expect(resolve('/shared-workspace/settings').app).toBe('main');
  });

  it.each(['/projects', '/project/environment-demo/tasks', '/channels/chn_123'])(
    'routes the deep link %s into the main SPA',
    (path) => {
      expect(resolve(path)).toMatchObject({ app: 'main', pathname: path });
    },
  );

  it('prefers hl over the cookie over Accept-Language', () => {
    expect(resolve('/', { 'accept-language': 'de-DE' }).locale).toBe('de-DE');
    expect(resolve('/', { 'accept-language': 'de-DE', 'cookie': 'LOBE_LOCALE=fr-FR' }).locale).toBe(
      'fr-FR',
    );
    expect(resolve('/?hl=ko-KR', { cookie: 'LOBE_LOCALE=fr-FR' }).locale).toBe('ko-KR');
  });

  it('asks to persist hl only when the browser has no locale cookie yet', () => {
    expect(resolve('/?hl=ko-KR').persistLocale).toBe('ko-KR');
    expect(resolve('/?hl=ko-KR', { cookie: 'LOBE_LOCALE=fr-FR' }).persistLocale).toBeUndefined();
    expect(resolve('/?hl=../../x').persistLocale).toBe('en-US');
  });

  it('takes the variant the gateway resolved and strips its prefix', () => {
    expect(resolve('/spa/zh-CN__1/agent/agt_1/docs', { 'accept-language': 'de-DE' })).toEqual({
      app: 'main',
      gatewayResolved: true,
      isMobile: true,
      locale: 'zh-CN',
      pathname: '/agent/agt_1/docs',
    });
    expect(resolve('/spa/zh-CN__0')).toMatchObject({ app: 'main', pathname: '/' });
  });

  it('ignores a locale cookie that is not valid percent-encoding', () => {
    expect(
      resolve('/', { 'accept-language': 'de-DE', 'cookie': 'LOBE_LOCALE=%E0%A4%A' }).locale,
    ).toBe('de-DE');
  });

  it('never trusts an invalid locale inside a gateway prefix', () => {
    expect(resolve('/spa/..%2Fapi__0/agent').locale).toBe('en-US');
  });

  it.each(['/share/t/topic-1', '/acceptance/acc-1', '/u/someone', '/u'])(
    'keeps %s on the desktop bundle for a phone',
    (pathname) => {
      const route = resolvePageRoute(
        new URL(`https://app.example.com${pathname}`),
        new Headers({
          'user-agent':
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
        }),
      );

      expect(route.isMobile).toBe(false);
    },
  );

  it('still gives other pages the mobile bundle on a phone', () => {
    const route = resolvePageRoute(
      new URL('https://app.example.com/user/someone'),
      new Headers({
        'user-agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      }),
    );

    expect(route.isMobile).toBe(true);
  });
});
