// @vitest-environment node
import { expect, vi } from 'vitest';

import { codeOf, insertAccessToken, redeem, refresh, signIn, tokensOf } from './flows';
import { describeParity, type Scenario } from './parity';

const redirect_uri = 'https://app.test/callback';

const scenarios: Record<string, Scenario> = {
  'a web app from its creation to its end': async ({ browser, call, pool }) => {
    const { app, secret } = await call('create', ({ apps }) =>
      apps('user_a').create({
        description: 'About it',
        issueSecret: true,
        logoUri: 'https://app.test/logo.png',
        name: 'App',
        redirectUris: [redirect_uri],
        type: 'web',
      }),
    );
    const client = { client_id: app.id, redirect_uri };
    const b = browser('user_b');
    const code = codeOf(await signIn(b, { ...client, prompt: 'consent' }));
    const tokens = tokensOf(await redeem(b, code, { ...client, client_secret: secret! }));
    // It is recorded in the background.
    await vi.waitFor(async () => {
      const { rows } = await pool.query('SELECT last_used_at FROM oidc_clients');
      if (!rows[0].last_used_at) throw new Error('not recorded yet');
    });
    await call('read', ({ apps }) => apps('user_a').findById(app.id));

    const next = await call('rotate', ({ apps }) => apps('user_a').rotateSecret(app.id));
    await refresh(b, tokens.refresh_token, { client_id: app.id, client_secret: secret! });
    await refresh(b, tokens.refresh_token, { client_id: app.id, client_secret: next! });
    await call('disable', ({ apps }) => apps('user_a').setEnabled(app.id, false));
    await refresh(b, tokens.refresh_token, { client_id: app.id, client_secret: next! });
    await call('enable', ({ apps }) => apps('user_a').setEnabled(app.id, true));
    await call('move', ({ apps }) => apps('user_a').markIssuerMigrated(app.id));
    const moved = await call('read', ({ apps }) => apps('user_a').findById(app.id));
    expect(moved?.issuerMigratedAt).toBeInstanceOf(Date);
    await insertAccessToken(pool, { clientId: app.id });
    await call('delete', ({ apps }) => apps('user_a').delete(app.id));
    await call('read again', ({ apps }) => apps('user_a').findById(app.id));
  },
  'settings': async ({ call }) => {
    const create = (name: string, params: object) =>
      call(`create ${name}`, ({ apps }) => apps('user_a').create({ name, ...params }));
    const { app: web } = await create('web', { type: 'web' });
    const { app: device } = await create('device', {
      issueSecret: true,
      redirectUris: [redirect_uri],
      scopes: ['openid', 'agent:read'],
      type: 'device',
    });
    const update = (id: string, value: object) =>
      call('update', ({ apps }) => apps('user_a').update(id, value));
    await update(web.id, {
      description: 'New',
      logoUri: 'https://app.test/logo.png',
      name: 'New',
      redirectUris: [redirect_uri],
      scopes: ['openid'],
    });
    await call('read', ({ apps }) => apps('user_a').findById(web.id));
    await update(web.id, { logoUri: null });
    await update(web.id, { description: '' });
    await update(device.id, { redirectUris: [redirect_uri] });
    await call('rotate device', ({ apps }) => apps('user_a').rotateSecret(device.id));
    await call('rotate web', ({ apps }) => apps('user_a').rotateSecret(web.id));
    await call('list', ({ apps }) => apps('user_a').list());
  },
  'apps of somebody else': async ({ call, pool }) => {
    await pool.query(
      `INSERT INTO workspaces (id, slug, name, primary_owner_id) VALUES ('ws_a', 'a', 'A', 'user_a')`,
    );
    const { app: mine } = await call('create mine', ({ apps }) =>
      apps('user_a').create({ name: 'Mine', type: 'web' }),
    );
    const { app: shared } = await call('create shared', ({ apps }) =>
      apps('user_a', 'ws_a').create({ name: 'Shared', type: 'web' }),
    );
    for (const [user, workspace, id] of [
      ['user_b', undefined, mine.id],
      ['user_a', 'ws_a', mine.id],
      ['user_a', undefined, shared.id],
      ['user_b', 'ws_a', shared.id],
      ['user_a', undefined, 'lca_unknown'],
    ] as const) {
      await call('read', ({ apps }) => apps(user, workspace).findById(id));
      await call('update', ({ apps }) => apps(user, workspace).update(id, { name: 'Taken' }));
      await call('disable', ({ apps }) => apps(user, workspace).setEnabled(id, false));
      await call('move', ({ apps }) => apps(user, workspace).markIssuerMigrated(id));
      await call('rotate', ({ apps }) => apps(user, workspace).rotateSecret(id));
      await call('list', ({ apps }) => apps(user, workspace).list());
    }
    await call('delete', ({ apps }) => apps('user_b').delete(mine.id));
    await call('delete', ({ apps }) => apps('user_b', 'ws_a').delete(shared.id));
  },
  'an app registers itself': async ({ browser, call, pool }) => {
    await pool.query(
      `INSERT INTO workspaces (id, slug, name, primary_owner_id) VALUES ('ws_a', 'a', 'A', 'user_a')`,
    );
    for (const workspace of [undefined, 'ws_a']) {
      const { token } = await call('allow', ({ apps }) =>
        apps('user_a', workspace).createRegistrationToken(),
      );
      await browser().send('/oidc/reg', {
        headers: { authorization: `Bearer ${token}` },
        json: { client_name: 'App', redirect_uris: [redirect_uri] },
      });
      await call('list', ({ apps }) => apps('user_a', workspace).list());
    }
    await call('allow', ({ apps }) => apps('user_a').createRegistrationToken());
  },
};

describeParity('apps', scenarios);
