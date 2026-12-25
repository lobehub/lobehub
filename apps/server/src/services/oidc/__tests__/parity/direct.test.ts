// @vitest-environment node
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Exchange, RequestOptions } from './browser';
import {
  answerPages,
  authorizeUrl,
  codeOf,
  confirmDevice,
  DESKTOP_REDIRECT,
  insertApp,
  interactionOf,
  redeem,
  redeemDevice,
  startDevice,
  type Tokens,
  tokensOf,
} from './flows';
import { edgeConfig } from './mainService';
import { openPerson, type Person } from './person';
import { APP_URL, DIRECT_URL, type Services, startServices } from './services';

const serverUrl = process.env.OIDC_PARITY_DATABASE_URL;
const REDIRECT = 'https://app.test/callback';
const app = { client_id: 'lca_app', redirect_uri: REDIRECT };

describe.skipIf(!serverUrl)("the OIDC service's own domain", () => {
  let running: Services;

  beforeAll(async () => {
    running = await startServices(serverUrl!, 'direct');
  }, 180_000);

  afterAll(async () => {
    await running?.stop();
  }, 180_000);

  beforeEach(async () => {
    await running.database.reset();
    await insertApp(running.database.pool);
  });

  const openBrowser = (userId?: string) => openPerson(running, userId, app);
  const signIn = async (person: Person, changes?: Record<string, string>) =>
    (await person.signIn(changes)).tokens;
  const issuerOf = ({ access_token }: Tokens) => decodeJwt(access_token).iss;
  /** Signs in at the domain of the main service. */
  const codeAtMain = async ({ web }: Person) => {
    let current = await web.send(authorizeUrl({ ...app, prompt: 'consent' }));
    while (interactionOf(current)) {
      const form = { consent: 'accept', uid: interactionOf(current)! };
      current = await web.follow(await web.send('/oidc/consent', { form }));
    }
    return codeOf(current);
  };

  it('describes itself where clients look for the issuer', async () => {
    const { direct } = openBrowser();
    for (const name of ['openid-configuration', 'oauth-authorization-server']) {
      const { body } = await direct.send(`/.well-known/${name}`);
      expect(body).toMatchObject({
        authorization_endpoint: `${DIRECT_URL}/auth`,
        device_authorization_endpoint: `${DIRECT_URL}/device/auth`,
        issuer: DIRECT_URL,
        jwks_uri: `${DIRECT_URL}/jwks`,
        token_endpoint: `${DIRECT_URL}/token`,
      });
    }
  });

  it('asks for consent in LobeHub and issues tokens of its own issuer', async () => {
    const person = openBrowser('user_a');
    const page = await person.authorize();
    expect(page.headers.location).toMatch(`${APP_URL}/oauth/consent/`);

    const uid = interactionOf(page)!;
    const details = await person.web.send(`/oidc/interaction/${uid}`);
    expect(details.body).toMatchObject({ clientId: 'lca_app', prompt: 'consent', uid });

    const end = await person.answer(page);
    expect(end.headers.location).toMatch(REDIRECT);
    expect(new URL(end.headers.location).searchParams.get('iss')).toBe(DIRECT_URL);

    const tokens = tokensOf(await person.redeem(codeOf(end)));
    expect(issuerOf(tokens)).toBe(DIRECT_URL);
    expect(decodeJwt(tokens.id_token).iss).toBe(DIRECT_URL);
    const accepted = await running.main.loginTokens.validateOIDCJWT(tokens.access_token);
    expect(accepted).toMatchObject({ clientId: 'lca_app', userId: 'user_a' });
    expect(person.direct.cookies.has('_session')).toBe(false);
  });

  // The user answers on the pages of LobeHub, which is too late to see it.
  it('remembers on which domain an authorization started', async () => {
    const person = openBrowser('user_a');
    await person.authorize();
    await person.web.send(authorizeUrl({ ...app, prompt: 'consent' }));
    const { rows } = await running.database.pool.query(
      "SELECT data ->> 'lobeHost' AS host, data -> 'lobeDirect' AS direct FROM oidc_interactions ORDER BY created_at",
    );
    expect(rows).toEqual([
      { direct: true, host: new URL(DIRECT_URL).host },
      { direct: null, host: new URL(running.main.origin).host },
    ]);
  });

  it('keeps the issuer of a login, wherever it is renewed', async () => {
    const person = openBrowser('user_a');
    // A web app only gets a refresh token when it asks for consent.
    const direct = await signIn(person, { prompt: 'consent' });
    const form = { ...app, grant_type: 'refresh_token' };
    const renewed = tokensOf(
      await person.web.send('/oidc/token', {
        form: { ...form, refresh_token: direct.refresh_token },
      }),
    );
    expect(issuerOf(renewed)).toBe(DIRECT_URL);

    // And the other way round.
    const forwarded = tokensOf(await redeem(person.web, await codeAtMain(person), app));
    expect(issuerOf(forwarded)).toBe(`${APP_URL}/oidc`);
    const later = await person.direct.send('/token', {
      form: { ...form, refresh_token: forwarded.refresh_token },
    });
    expect(issuerOf(tokensOf(later))).toBe(`${APP_URL}/oidc`);
  });

  it('lets a user pass who has allowed the client all of it before', async () => {
    const person = openBrowser('user_a');
    const less = { scope: 'openid profile' };
    await signIn(person, less);

    expect((await person.authorize(less)).headers.location).toMatch(REDIRECT);
    // Each login has a grant of its own, so one can be revoked without the other.
    const { rows } = await running.database.pool.query('SELECT id FROM oidc_grants');
    expect(rows).toHaveLength(2);

    // Many logins that asked for less do not hide the one that allowed it.
    await running.database.pool.query(`
      INSERT INTO oidc_grants (id, data, expires_at, user_id, client_id)
      SELECT 'less-' || n, jsonb_set(data, '{openid,scope}', '"openid"'), expires_at, user_id, client_id
      FROM (SELECT * FROM oidc_grants LIMIT 1) AS one, generate_series(1, 30) AS n`);
    expect((await openBrowser('user_a').authorize(less)).headers.location).toMatch(REDIRECT);
    for (const [who, changes] of [
      ['user_a', { ...less, prompt: 'consent' }],
      ['user_a', { ...less, prompt: 'login' }],
      ['user_a', { scope: 'openid profile email' }],
      ['user_b', less],
    ] as const) {
      const page = await openBrowser(who).authorize(changes);
      expect(interactionOf(page) ?? page.headers.location, JSON.stringify([who, changes])).toMatch(
        /^[\w-]{43}$/,
      );
    }

    await running.database.pool.query('DELETE FROM oidc_grants');
    expect(interactionOf(await person.authorize(less))).toBeDefined();
  });

  it('lets a user pass to the MCP endpoint only who has allowed the client that', async () => {
    const person = openBrowser('user_a');
    const mcp = { resource: `${APP_URL}/mcp`, scope: 'openid' };
    await signIn(person, { scope: 'openid' });
    expect(interactionOf(await person.authorize(mcp))).toBeDefined();

    await signIn(person, mcp);
    const { pool } = running.database;
    const { rows } = await pool.query('SELECT id FROM oidc_grants');
    expect((await person.authorize(mcp)).headers.location).toMatch(REDIRECT);
    // The new grant says so by itself: it counts when the earlier ones are gone.
    await pool.query('DELETE FROM oidc_grants WHERE id = ANY($1)', [rows.map(({ id }) => id)]);
    expect((await person.authorize(mcp)).headers.location).toMatch(REDIRECT);
  });

  it('lets a user pass to the API only who has allowed the client more than the MCP endpoint', async () => {
    // Without scopes of its own, so its tokens open all of the API.
    const redirect_uri = 'http://localhost:8787/lobehub-oidc/consent/callback';
    const person = openPerson(running, 'user_a', { client_id: 'lobehub-market', redirect_uri });
    const api = { scope: 'openid' };
    const mcp = { ...api, resource: `${APP_URL}/mcp` };
    await signIn(person, mcp);
    const scopesAt = async (changes: Record<string, string>) => {
      const uid = interactionOf(await person.authorize(changes));
      return ((await person.web.send(`/oidc/interaction/${uid}`)).body as { scopes: string[] })
        .scopes;
    };
    expect(await scopesAt(api)).toEqual(['openid', 'api']);
    expect(await scopesAt({ ...api, prompt: 'consent' })).toEqual(['openid', 'api']);

    await signIn(person, api);
    expect((await person.authorize(api)).headers.location).toMatch(redirect_uri);
    // Allowed already, so this is a login to the API like any other one.
    expect(await scopesAt({ ...api, prompt: 'consent' })).toEqual(['openid']);
    expect((await person.authorize(mcp)).headers.location).toMatch(redirect_uri);
  });

  // `auth_time` says that the user was there, so nobody may answer for them.
  it('asks the user when the client wants to know how old the sign-in is', async () => {
    const person = openBrowser('user_a');
    const page = await person.authorize({ max_age: '60' });
    expect(interactionOf(page)).toBeDefined();
    const { body } = await person.web.send(`/oidc/interaction/${interactionOf(page)}`);
    expect(body).toMatchObject({ prompt: 'login' });
  });

  it('asks the user when the client expects another one', async () => {
    const { id_token } = (await openBrowser('user_a').signIn()).tokens;
    const other = openBrowser('user_b');
    await other.signIn(); // so nothing would be asked any more
    const page = await other.authorize({ id_token_hint: id_token });
    expect(interactionOf(page)).toBeDefined();
    const { body } = await other.web.send(`/oidc/interaction/${interactionOf(page)}`);
    expect(body).toMatchObject({ prompt: 'login' });
  });

  it('says when the user signed in, not when they allowed the client', async () => {
    const person = openBrowser('user_a');
    const consent = await person.answer(await person.authorize({ max_age: '60' }));
    const signedIn = Math.floor(Date.now() / 1000);
    expect(interactionOf(consent)).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 2100));
    const { id_token } = tokensOf(await person.redeem(codeOf(await person.answer(consent))));
    expect(decodeJwt(id_token).auth_time).toBeLessThanOrEqual(signedIn);
  });

  it('makes the user confirm a program that anyone could pretend to be', async () => {
    const person = openBrowser('user_a');
    for (let round = 0; round < 2; round++) {
      const page = await person.authorize({
        client_id: 'lobehub-desktop',
        redirect_uri: `${APP_URL}/oidc/callback/desktop`,
      });
      const { body } = await person.web.send(`/oidc/interaction/${interactionOf(page)}`);
      expect(body).toMatchObject({ prompt: 'login' });
      await person.answer(page);
    }
  });

  it('only takes an answer from the browser that started the authorization', async () => {
    const victim = openBrowser('user_a');
    await signIn(victim); // so nothing would be asked any more

    // The attacker starts, and makes the victim open the link.
    const attacker = openBrowser();
    const started = await attacker.direct.send(authorizeUrl(app).replace('/oidc', ''));
    const answered = await victim.web.follow(started);
    const back = answered.headers.location;
    expect(back).toMatch(`${DIRECT_URL}/auth/`);

    // The victim's browser has not started it.
    const refused = await victim.direct.send(back);
    expect(refused.headers.location).toMatch('/oauth/error');

    // The attacker's browser has, but does not know the answer.
    const uid = new URL(back).pathname;
    for (const guess of [uid, `${uid}?answer=`, `${uid}?answer=${'a'.repeat(43)}`]) {
      const stolen = await attacker.direct.send(guess);
      expect(stolen.headers.location, guess).toMatch('/oauth/error');
    }
  });

  it('takes the answer of a browser that has sent it twice', async () => {
    const person = openBrowser('user_a');
    const started = await person.direct.send(authorizeUrl(app).replace('/oidc', ''));
    // A page that goes on twice, or an impatient user. Only one of the answers arrives.
    const [first, second] = await Promise.all([
      person.web.follow(started),
      person.web.follow(started),
    ]);
    expect(first.headers.location).toMatch(`${DIRECT_URL}/auth/`);
    expect(second.headers.location).toBe(first.headers.location);
    expect(interactionOf(await person.goOn(first))).toBeDefined();
  });

  it('creates one grant for a consent that is sent twice', async () => {
    const person = openBrowser('user_a');
    const uid = interactionOf(await person.authorize())!;
    const accept = () => person.web.send('/oidc/consent', { form: { consent: 'accept', uid } });
    await Promise.all([accept(), accept()]);
    const end = await person.goOn(await accept());
    tokensOf(await person.redeem(codeOf(end)));

    // Revoking the one that the user sees has to revoke all.
    const { rows } = await running.database.pool.query('SELECT id FROM oidc_grants');
    expect(rows).toHaveLength(1);
  });

  it('gives one code for an answer, however often the browser brings it', async () => {
    const person = openBrowser('user_a');
    const uid = interactionOf(await person.authorize())!;
    const answered = await person.web.send('/oidc/consent', { form: { consent: 'accept', uid } });
    const ends = await Promise.all(Array.from({ length: 6 }, () => person.direct.follow(answered)));
    const codes = ends.filter(({ headers }) => headers.location.includes('code='));
    expect(codes).toHaveLength(1);
  });

  it('lets a device in, however often the browser brings the answer', async () => {
    const { web } = openBrowser('user_a');
    const { device_code, user_code } = await startDevice(web);
    const uid = interactionOf(await confirmDevice(web, user_code))!;
    const answered = await web.send('/oidc/consent', { form: { consent: 'accept', uid } });
    await Promise.all(Array.from({ length: 6 }, () => web.follow(answered)));
    tokensOf(await redeemDevice(web, device_code));
  });

  // Node forgets this wish.
  it('asks the user again when a device wants a new sign-in', async () => {
    const { web } = openBrowser('user_a');
    await answerPages(web, await confirmDevice(web, (await startDevice(web)).user_code));

    const { device_code, user_code } = await startDevice(web, { max_age: '0' });
    const page = await confirmDevice(web, user_code);
    const { body } = await web.send(`/oidc/interaction/${interactionOf(page)}`);
    expect(body).toMatchObject({ prompt: 'login' });
    await answerPages(web, page);
    const { id_token } = tokensOf(await redeemDevice(web, device_code));
    expect(decodeJwt(id_token).auth_time).toBeTypeOf('number');
  });

  // Node uses up the code. Here only an answer with tokens does.
  it('exchanges a code after a request with a mistake', async () => {
    const person = openBrowser('user_a');
    const code = codeOf(await person.answer(await person.authorize()));
    const mistaken = await person.redeem(code, { resource: 'https://other.test/' });
    expect(mistaken).toMatchObject({ body: { error: 'invalid_target' }, status: 400 });
    tokensOf(await person.redeem(code));
  });

  it('exchanges a code once, however many requests bring it', async () => {
    const person = openBrowser('user_a');
    const code = codeOf(await person.answer(await person.authorize()));
    const answers = await Promise.all(Array.from({ length: 6 }, () => person.redeem(code)));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 400, 400, 400, 400, 400]);
  });

  it.each(['accept', 'deny'])(
    'does not send the answer (%s) to an address that the app has given up',
    async (consent) => {
      const person = openBrowser('user_a');
      const page = await person.authorize();
      await running.database.pool.query(
        "UPDATE oidc_clients SET redirect_uris = '{https://app.test/new}'",
      );
      const end = await person.answer(page, consent);
      expect(end.headers.location).toMatch('/oauth/error');
    },
  );

  it('gives another account another answer', async () => {
    const person = openBrowser('user_a');
    const started = await person.direct.send(authorizeUrl(app).replace('/oidc', ''));
    const attacker = await person.web.follow(started);
    const victim = await openBrowser('user_b').web.follow(started);
    expect(victim.headers.location).not.toBe(attacker.headers.location);
    // The first one started it, but the last answer is that of somebody else.
    const refused = await person.direct.send(attacker.headers.location);
    expect(refused.headers.location).toMatch('/oauth/error');
  });

  it('starts over on the same domain when the account has changed meanwhile', async () => {
    const person = openBrowser('user_a');
    const page = await person.authorize();
    person.web.userId = 'user_b';
    const restarted = await person.web.send('/oidc/consent', {
      form: { consent: 'accept', uid: interactionOf(page)! },
    });
    expect(restarted.headers.location).toMatch(`${DIRECT_URL}/auth?`);

    const end = await person.answer(await person.goOn(restarted));
    const { access_token } = tokensOf(await person.redeem(codeOf(end)));
    expect(decodeJwt(access_token).sub).toBe('user_b');
  });

  it.each([
    ['a web app', {}, '/oidc/session-sign-in/'],
    ['a web app that names the user', { prompt: 'login' }, '/oidc/confirm-sign-in/'],
    [
      'the desktop app',
      { client_id: 'lobehub-desktop', redirect_uri: DESKTOP_REDIRECT },
      '/oidc/confirm-sign-in/',
    ],
  ])('sends a signed-out user of %s to sign in first', async (_, changes, next) => {
    const person = openBrowser();
    const page = await person.authorize(changes);
    const { pathname, searchParams } = new URL(page.headers.location, APP_URL);
    expect(pathname).toBe('/signin');
    const callback = searchParams.get('callbackUrl')!;
    expect(callback).toMatch(`${APP_URL}${next}`);

    person.web.userId = 'user_a';
    const back = await person.goOn(await person.web.send(callback.slice(APP_URL.length)));
    expect(interactionOf(back)).toBeDefined();
    // The authorization is still good for the answer.
    const answered = await person.answer(back);
    expect(answered.headers.location).not.toMatch('/signin');
  });

  it('tells the client what the user or the request does not allow', async () => {
    const person = openBrowser('user_a');
    const errorOf = ({ headers }: Exchange) => new URL(headers.location).searchParams.get('error');

    const page = await person.authorize();
    expect(errorOf(await person.answer(page, 'deny'))).toBe('access_denied');
    expect(errorOf(await person.authorize({ prompt: 'none' }))).toBe('login_required');
  });

  /** Signs in the CLI, which reaches the service by `ask`, in the person's browser. */
  const signInDevice = async (
    { web }: Person,
    ask: (path: string, options: RequestOptions) => Promise<Exchange>,
  ) => {
    const { body } = await ask('/device/auth', {
      form: { client_id: 'lobehub-cli', scope: 'openid profile offline_access' },
    });
    const code = body as Record<string, string>;
    expect(code.verification_uri).toBe(`${APP_URL}/oidc/device`);

    let page = await web.send(`/oidc/device?user_code=${code.user_code}`);
    page = await web.submitForm(page);
    const { searchParams } = new URL(page.headers.location, APP_URL);
    page = await web.send('/oidc/device', {
      form: { confirm: 'yes', user_code: code.user_code, xsrf: searchParams.get('xsrf')! },
    });
    while (!page.headers.location?.includes('/device/success')) {
      const uid = interactionOf(page);
      page = uid
        ? await web.send('/oidc/consent', { form: { consent: 'accept', uid } })
        : await web.follow(page);
    }
    return tokensOf(
      await ask('/token', {
        form: {
          client_id: 'lobehub-cli',
          device_code: code.device_code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        },
      }),
    );
  };

  it('shows a device the page in LobeHub, and answers it as the domain that it asked', async () => {
    const person = openBrowser('user_a');
    const onDirect = () => signInDevice(person, (path, it) => person.direct.send(path, it));
    const onMain = () => signInDevice(person, (path, it) => person.web.send(`/oidc${path}`, it));

    // The browser remembers what the user allowed the CLI, whichever domain it was for.
    const issuers = [];
    for (const start of [onDirect, onMain, onDirect]) issuers.push(issuerOf(await start()));
    expect(issuers).toEqual([DIRECT_URL, `${APP_URL}/oidc`, DIRECT_URL]);
  });

  it('believes nothing that only the main service may say', async () => {
    const { direct } = openBrowser();
    const headers = {
      'x-lobe-oidc-credential': 'main-service-credential-of-32-characters',
      'x-lobe-oidc-entry': 'lobehub.test',
      'x-lobe-oidc-user': 'user_a',
    };
    const started = await direct.send(authorizeUrl(app).replace('/oidc', ''), { headers });
    expect(started.headers.location).toMatch(`${APP_URL}/oidc/session-sign-in/`);
    const { rows } = await running.database.pool.query('SELECT data FROM oidc_interactions');
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toMatchObject({ lobeDirect: true, lobeHost: 'id.test' });
    expect(JSON.stringify(rows)).not.toContain('user_a');

    for (const path of [
      '/oidc/auth',
      '/oidc/token',
      '/device',
      '/lobehub.oidc.v1.TokenService/GetInternalKeys',
    ])
      expect((await direct.send(path, { headers })).status, path).toBe(404);
  });

  it('refuses a new app at the main domain once it has to use this one', async () => {
    const HOUR = 3_600_000;
    const at = (offset: number) => new Date(Date.now() + offset).toISOString();
    const createdAt = (offset: number) =>
      running.database.pool.query("UPDATE oidc_clients SET created_at = $1 WHERE id = 'lca_app'", [
        at(offset),
      ]);
    const person = openBrowser('user_a');
    const starts = async () => {
      const { headers } = await person.web.send(authorizeUrl({ ...app, prompt: 'consent' }));
      return new URL(headers.location, APP_URL).searchParams.get('error') ?? 'started';
    };
    const redeems = async () => {
      const form = { ...app, code: 'x', code_verifier: 'x', grant_type: 'authorization_code' };
      return (await person.web.send('/oidc/token', { form })).body;
    };
    const refused = {
      error: 'unauthorized_client',
      error_description: `this app has to use the issuer ${DIRECT_URL}`,
    };
    const item = { enabled: true, issuer: DIRECT_URL, since: at(-HOUR) };

    try {
      await createdAt(0);
      expect(await starts()).toBe('started');

      edgeConfig.oauth_app_issuer = item;
      expect(await starts()).toBe(refused.error);
      expect(await redeems()).toEqual(refused);
      expect(issuerOf(await signIn(person))).toBe(DIRECT_URL);

      // Its owner may have been shown the address of the main domain.
      await createdAt(-2 * HOUR);
      expect(await starts()).toBe('started');
      expect(await redeems()).toMatchObject({ error: 'invalid_grant' });

      // LobeHub's own clients are no such apps.
      expect(await startDevice(person.web)).toMatchObject({ user_code: expect.any(String) });

      await createdAt(0);
      edgeConfig.oauth_app_issuer = { ...item, enabled: false };
      expect(await starts()).toBe('started');
    } finally {
      delete edgeConfig.oauth_app_issuer;
    }
  });

  // Its owner follows the prompt on the page of the app: first both addresses, then only this one.
  it('treats an app as new once its owner says that it has moved here', async () => {
    const HOUR = 3_600_000;
    const { pool } = running.database;
    const OLD_ISSUER = `${APP_URL}/oidc`;
    const person = openBrowser('user_a');
    const renew = (at: 'direct' | 'web', { refresh_token }: Tokens) =>
      person[at].send(at === 'web' ? '/oidc/token' : '/token', {
        form: { ...app, grant_type: 'refresh_token', refresh_token },
      });
    await pool.query("UPDATE oidc_clients SET created_at = now() - interval '2 hours'");
    edgeConfig.oauth_app_issuer = {
      enabled: true,
      issuer: DIRECT_URL,
      since: new Date(Date.now() - HOUR).toISOString(),
    };
    try {
      let earlier = tokensOf(await redeem(person.web, await codeAtMain(person), app));
      // The old version sends the user off and the new one gets the answer.
      const between = tokensOf(await person.redeem(await codeAtMain(person)));
      expect([issuerOf(earlier), issuerOf(between)]).toEqual([OLD_ISSUER, OLD_ISSUER]);
      const pending = await codeAtMain(person);

      await pool.query('UPDATE oidc_clients SET issuer_migrated_at = now()');
      const refused = {
        error: 'unauthorized_client',
        error_description: `this app has to use the issuer ${DIRECT_URL}`,
      };
      const { headers } = await person.web.send(authorizeUrl({ ...app, prompt: 'consent' }));
      expect(new URL(headers.location, APP_URL).searchParams.get('error')).toBe(refused.error);
      expect((await redeem(person.web, pending, app)).body).toEqual(refused);
      expect((await renew('web', earlier)).body).toEqual(refused);

      expect(issuerOf(tokensOf(await person.redeem(pending)))).toBe(OLD_ISSUER);
      earlier = tokensOf(await renew('direct', earlier));
      expect(issuerOf(earlier)).toBe(OLD_ISSUER);
      expect(decodeJwt(earlier.id_token).iss).toBe(OLD_ISSUER);
      const later = await signIn(person, { prompt: 'consent' });
      expect(issuerOf(later)).toBe(DIRECT_URL);
      expect(decodeJwt(later.id_token).sub).toBe(decodeJwt(earlier.id_token).sub);
    } finally {
      delete edgeConfig.oauth_app_issuer;
    }
  });

  // The user enters the code in LobeHub, whichever domain the device has asked.
  it('lets the device of a new app in that has asked here', async () => {
    const grants = ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'];
    await insertApp(running.database.pool, {
      application_type: 'native',
      grants,
      id: 'lca_device',
    });
    const client = { client_id: 'lca_device', scope: 'openid profile' };
    const { direct, web } = openBrowser('user_a');
    edgeConfig.oauth_app_issuer = {
      enabled: true,
      issuer: DIRECT_URL,
      since: new Date(Date.now() - 3_600_000).toISOString(),
    };
    try {
      const { body } = await direct.send('/device/auth', { form: client });
      const { device_code, user_code } = body as { device_code: string; user_code: string };
      await answerPages(web, await confirmDevice(web, user_code));
      const form = { ...client, device_code, grant_type: grants[0] };
      expect((await web.send('/oidc/token', { form })).body).toMatchObject({
        error: 'unauthorized_client',
      });
      expect(issuerOf(tokensOf(await direct.send('/token', { form })))).toBe(DIRECT_URL);

      expect((await web.send('/oidc/device/auth', { form: client })).body).toMatchObject({
        error: 'unauthorized_client',
      });
    } finally {
      delete edgeConfig.oauth_app_issuer;
    }
  });

  it('sends an app here to register itself once new ones have to use this domain', async () => {
    const token = 'registration-token-of-exactly-43-characters';
    const now = Math.floor(Date.now() / 1000);
    await running.database.pool.query(
      `INSERT INTO oidc_access_tokens (id, data, expires_at, user_id, client_id)
        VALUES ($1, $2, to_timestamp($3), 'user_b', 'urn:lobehub:registration')`,
      [
        token,
        {
          exp: now + 60,
          iat: now,
          jti: token,
          kind: 'InitialAccessToken',
          policies: ['lobehub-owner'],
        },
        now + 60,
      ],
    );
    const metadata = {
      headers: { authorization: `Bearer ${token}` },
      json: { client_name: 'App', redirect_uris: [REDIRECT] },
    };
    const { direct, web } = openBrowser();
    edgeConfig.oauth_app_issuer = {
      enabled: true,
      issuer: DIRECT_URL,
      since: new Date(Date.now() - 1000).toISOString(),
    };
    try {
      expect((await web.send('/oidc/reg', metadata)).body).toEqual({
        error: 'unauthorized_client',
        error_description: `this app has to use the issuer ${DIRECT_URL}`,
      });
      // The token is not used up.
      expect(await direct.send('/reg', metadata)).toMatchObject({ status: 201 });
    } finally {
      delete edgeConfig.oauth_app_issuer;
    }
  });

  it('does not open an authorization of the main domain by its id', async () => {
    const started = await openBrowser('user_a').web.send(authorizeUrl(app));
    const uid = interactionOf(started)!;
    const other = await openBrowser('user_b').web.send(`/oidc/interaction/${uid}`);
    expect(other.status).toBe(400);
  });

  it('has nobody to sign out', async () => {
    const { direct } = openBrowser();
    const end = await direct.send('/session/end');
    expect(end.headers.location).toBe(`${DIRECT_URL}/session/end/success`);
  });
});
