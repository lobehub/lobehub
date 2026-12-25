// @vitest-environment node
import { codeOf, insertApp, redeem, refresh, signIn, tokensOf } from './flows';
import { describeParity, type Scenario } from './parity';

const app = { client_id: 'lca_app', redirect_uri: 'https://app.test/callback' };

/** A login keeps the issuer that its grant names, whichever implementation renews it. */
const scenario =
  (change: string): Scenario =>
  async ({ browser, pool }) => {
    const b = browser('user_a');
    await insertApp(pool);
    const old = tokensOf(
      await redeem(b, codeOf(await signIn(b, { ...app, prompt: 'consent' })), app),
    );
    await pool.query(`UPDATE oidc_grants SET data = ${change}`);
    await refresh(b, old.refresh_token, { client_id: app.client_id });
    // Another authorization uses the same grant.
    await redeem(b, codeOf(await signIn(b, app)), app);
  };

describeParity('issuer of a grant', {
  'another one': scenario(`jsonb_set(data, '{lobeIssuer}', '"https://id.lobehub.test/oidc"')`),
  'none recorded': scenario("data - 'lobeIssuer'"),
});
