// @vitest-environment node
import { expect } from 'vitest';

import { defaultClients } from '@/libs/oidc-provider/config';
import { locales } from '@/locales/resources';

import {
  authorizeUrl,
  codeOf,
  goOn,
  interactionOf,
  redeem,
  refresh,
  signIn,
  tokensOf,
} from './flows';
import { describeParity, type Scenario } from './parity';
import { APP_URL } from './services';

/** What both implementations write down for themselves. A new entry in one of them fails here. */
const lists: Record<string, Scenario> = {
  'every client of LobeHub': async ({ browser }) => {
    for (const { client_id, redirect_uris = [] } of defaultClients) {
      const b = browser('user_a');
      for (const redirect_uri of redirect_uris) {
        const page = await b.send(authorizeUrl({ client_id, redirect_uri, resource: undefined }));
        const uid = interactionOf(page);
        if (uid) await b.send(`/oidc/interaction/${uid}`);
      }
      const cli = browser();
      await cli.send('/oidc/device/auth', { form: { client_id, scope: 'openid' } });
      await cli.send('/oidc/token', { form: { client_id, grant_type: 'client_credentials' } });
    }
  },
  'every language': async ({ browser }) => {
    const b = browser('user_a');
    for (const ui_locales of [...locales, 'cn', 'en', 'fa', 'zh', 'zh-Hans', 'zh-Hant-TW', 'xx'])
      await b.send(authorizeUrl({ ui_locales }));
  },
};

/** How LobeHub ends what belongs to a user. */
const endings: Record<string, Scenario> = {
  'the user signs out of the web app': async ({ browser }) => {
    const b = browser('user_a');
    await signIn(b);
    await browser().send('/oidc/clear-session', { method: 'POST' });
    await b.send('/oidc/clear-session', { method: 'POST' });
    await b.send('/oidc/clear-session', { method: 'POST' });
    await goOn(b, await b.send(authorizeUrl()));
  },
  'another user signs in to the web app': async ({ browser, call }) => {
    const b = browser('user_a');
    await call('nobody before', (it) => it.clearMismatchedSession('user_a', b));
    await signIn(b);
    await call('the same', (it) => it.clearMismatchedSession('user_a', b));
    await call('another', (it) => it.clearMismatchedSession('user_b', b));
    await call('again', (it) => it.clearMismatchedSession('user_b', b));
  },
  'a user is banned or signs out everywhere': async ({ browser, call }) => {
    const [a, other] = [browser('user_a'), browser('user_b')];
    const tokens = tokensOf(await redeem(a, codeOf(await signIn(a, { prompt: 'consent' }))));
    const kept = tokensOf(await redeem(other, codeOf(await signIn(other, { prompt: 'consent' }))));
    await call('revoke', async (it) => (await it.revokeUser('user_a')) ?? null);
    await refresh(a, tokens.refresh_token);
    await goOn(a, await a.send(authorizeUrl()));
    await refresh(other, kept.refresh_token);
  },
};

/** Without API scopes no token is limited to any. */
const withoutApiScopes: Record<string, Scenario> = {
  'the API after the MCP endpoint, with a scope that does not exist': async ({ browser }) => {
    const app = {
      client_id: 'lobehub-market',
      redirect_uri: 'http://localhost:8787/lobehub-oidc/consent/callback',
      scope: 'openid agent:read',
    };
    const b = browser('user_a');
    codeOf(await signIn(b, { ...app, resource: `${APP_URL}/mcp` }));
    const uid = interactionOf(await b.send(authorizeUrl(app)))!;
    const { body } = await b.send(`/oidc/interaction/${uid}`);
    expect(body).toMatchObject({ scopes: expect.arrayContaining(['openid', 'api']) });
  },
};

describeParity('lists', lists);
describeParity('endings', endings);
describeParity('scopes off', withoutApiScopes, { env: { OIDC_ENABLE_API_SCOPES: '' } });
