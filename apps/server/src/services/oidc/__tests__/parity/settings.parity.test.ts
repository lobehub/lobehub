// @vitest-environment node
import { defaultClients } from '@/libs/oidc-provider/config';
import { locales } from '@/locales/resources';

import {
  authorizeUrl,
  codeOf,
  goOn,
  insertApp,
  interactionOf,
  redeem,
  refresh,
  signIn,
  tokensOf,
} from './flows';
import { describeParity, type Scenario } from './parity';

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

/** The issuer has an address of its own, and there are logins from before. */
const moved: Record<string, Scenario> = {
  'old and new logins': async ({ browser, pool }) => {
    const b = browser('user_a');
    await b.send('/oidc/.well-known/openid-configuration');
    await b.send('/.well-known/oauth-authorization-server/oidc');
    const tokens = tokensOf(await redeem(b, codeOf(await signIn(b, { prompt: 'consent' }))));
    await refresh(b, tokens.refresh_token);

    await insertApp(pool);
    const app = { client_id: 'lca_app', redirect_uri: 'https://app.test/callback' };
    const old = tokensOf(
      await redeem(b, codeOf(await signIn(b, { ...app, prompt: 'consent' })), app),
    );
    await pool.query("UPDATE oidc_grants SET data = data - 'lobeIssuer'");
    await refresh(b, old.refresh_token, { client_id: 'lca_app' });
    await signIn(b, app);
  },
};

describeParity('lists', lists);
describeParity('endings', endings);
describeParity('issuer moved', moved, { env: { OIDC_ISSUER_ORIGIN: 'https://id.lobehub.test' } });
