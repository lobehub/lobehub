// @vitest-environment node
import { codeOf, insertApp, redeem, refresh, signIn, tokensOf } from './flows';
import { describeParity, type Scenario } from './parity';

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

describeParity('issuer moved', moved, { env: { OIDC_ISSUER_ORIGIN: 'https://id.lobehub.test' } });
