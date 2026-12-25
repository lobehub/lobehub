// @vitest-environment node
import type { Browser } from './browser';
import { codeOf, insertApp, redeem, refresh, signIn, tokensOf } from './flows';
import { describeParity, type Scenario } from './parity';

const signedIn = async (b: Browser) => {
  // One client keeps its tokens after the sign-out, the other one does not.
  const kept = tokensOf(await redeem(b, codeOf(await signIn(b, { prompt: 'consent' }))));
  await signIn(b, {
    client_id: 'lobehub-mobile',
    redirect_uri: 'com.lobehub.app://auth/callback',
    scope: 'openid profile',
  });
  return kept;
};

const end = (query: Record<string, string> = {}) =>
  `/oidc/session/end?${new URLSearchParams(query)}`;

const scenarios: Record<string, Scenario> = {
  'the user signs out': async ({ browser }) => {
    const b = browser('user_a');
    const kept = await signedIn(b);
    const asked = await b.send(end({ client_id: 'lobehub-desktop', state: 's' }));
    await b.follow(await b.submitForm(asked, { logout: 'yes' }));
    await refresh(b, kept.refresh_token);
    await signIn(b);
  },
  'the user stays signed in': async ({ browser }) => {
    const b = browser('user_a');
    const kept = await signedIn(b);
    await b.submitForm(await b.send(end()));
    const asked = await b.send(end({ client_id: 'lobehub-mobile' }));
    await b.follow(await b.submitForm(asked));
    await b.follow(
      await b.submitForm(await b.send(end({ id_token_hint: kept.id_token, state: 's' }))),
    );
    await refresh(b, kept.refresh_token);
    await signIn(b);
  },
  'nobody signed in': async ({ browser }) => {
    // The main service asks a browser without its own sign-in to sign in first.
    await browser().send(end({ client_id: 'lobehub-desktop' }));
    const b = browser('user_a');
    // Without anybody to ask, the form answers itself.
    await b.follow(await b.submitForm(await b.send(end({ client_id: 'lobehub-desktop' }))));
    await b.send(end());
  },
  'requests that are refused': async ({ browser, pool }) => {
    const b = browser('user_a');
    const { access_token, id_token } = await signedIn(b);
    await insertApp(pool);
    await b.send(end({ client_id: 'nobody' }));
    await b.send(end({ client_id: 'lobehub-mobile', id_token_hint: id_token }));
    await b.send(end({ id_token_hint: 'x' }));
    await b.send(end({ id_token_hint: access_token }));
    await b.send(end({ id_token_hint: `${id_token.slice(0, -4)}AAAA` }));
    await b.send(end({ client_id: 'lca_app', post_logout_redirect_uri: 'https://evil.test/' }));
    await b.send(end({ post_logout_redirect_uri: 'https://evil.test/' }));
    await b.send(`${end({ state: 'a' })}&state=b`);
    await b.send('/oidc/session/end', { form: { client_id: 'lobehub-desktop' } });
    await b.send('/oidc/session/end/confirm');
    await b.send('/oidc/session/end/confirm', { form: { logout: 'yes' } });
    await b.send('/oidc/session/end/confirm', { form: { logout: 'yes', xsrf: 'wrong' } });
    await b.send('/oidc/session/end/success?client_id=lca_app');
    await b.send('/oidc/session/end/success?client_id=nobody');
    await browser().send('/oidc/session/end/confirm', { form: { logout: 'yes', xsrf: 'x' } });
    await b.send(end({ client_id: 'nobody' }), { headers: { accept: 'text/html' } });
  },
};

describeParity('logout', scenarios);
