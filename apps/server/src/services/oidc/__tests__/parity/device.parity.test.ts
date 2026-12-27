// @vitest-environment node
import { expect } from 'vitest';

import type { Browser, Exchange } from './browser';
import { answerPages, goOn, interactionOf, refresh, tokensOf } from './flows';
import { describeParity, type Scenario } from './parity';
import { APP_URL } from './services';

const GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';

const start = async (cli: Browser, changes: Record<string, string> = {}) =>
  cli.send('/oidc/device/auth', {
    form: {
      client_id: 'lobehub-cli',
      resource: 'urn:lobehub:chat',
      scope: 'openid profile email offline_access',
      ...changes,
    },
    headers: { 'user-agent': 'cli/1', 'x-forwarded-for': '10.1.2.3, 10.0.0.1' },
  });

const poll = (cli: Browser, started: Exchange) =>
  cli.send('/oidc/token', {
    form: {
      client_id: 'lobehub-cli',
      device_code: (started.body as any).device_code,
      grant_type: GRANT_TYPE,
    },
  });

const userCodeOf = (started: Exchange) => (started.body as any).user_code as string;
const secretOf = ({ headers }: Exchange) =>
  new URL(headers.location, 'https://lobehub.test').searchParams.get('xsrf')!;

const confirm = async (
  b: Browser,
  userCode: string,
  extra: Record<string, string> = { confirm: 'yes' },
) => {
  const opened = await b.send('/oidc/device');
  const shown = await b.send('/oidc/device', {
    form: { user_code: userCode, xsrf: secretOf(opened) },
  });
  return b.send('/oidc/device', {
    form: { user_code: userCode, xsrf: secretOf(shown), ...extra },
  });
};

const scenarios: Record<string, Scenario> = {
  'a device signs in': async ({ browser }) => {
    const cli = browser();
    const b = browser('user_a');
    const started = await start(cli);
    await poll(cli, started);
    await answerPages(b, await goOn(b, await confirm(b, userCodeOf(started))));
    const tokens = tokensOf(await poll(cli, started));
    await poll(cli, started);
    await refresh(cli, tokens.refresh_token, { client_id: 'lobehub-cli' });

    // The session and the grant are there now.
    const second = await start(cli, { scope: 'openid' });
    await answerPages(b, await goOn(b, await confirm(b, userCodeOf(second))));
    await poll(cli, second);
    await confirm(b, userCodeOf(second));
  },
  'a device signs in to the MCP endpoint': async ({ browser, pool }) => {
    const cli = browser();
    const b = browser('user_a');
    const resource = `${APP_URL}/mcp`;
    const started = await start(cli, { resource, scope: 'openid' });
    await answerPages(b, await goOn(b, await confirm(b, userCodeOf(started))));
    tokensOf(await poll(cli, started));
    const { rows } = await pool.query("SELECT data -> 'resources' AS resources FROM oidc_grants");
    expect(rows).toEqual([{ resources: { [resource]: 'mcp' } }]);
  },
  // One service asks and goes on, while the other one takes the answers.
  'every question is opened twice': async ({ browser }) => {
    const cli = browser();
    const b = browser('user_a');
    const started = await start(cli);
    let current = await goOn(b, await confirm(b, userCodeOf(started)));
    for (let uid = interactionOf(current); uid; uid = interactionOf(current)) {
      await b.send(`/oidc/interaction/${uid}`);
      await b.send(`/oidc/interaction/${uid}`);
      const answered = await b.send('/oidc/consent', { form: { consent: 'accept', uid } });
      current = await goOn(b, answered);
    }
    tokensOf(await poll(cli, started));
  },
  'a pairing code from the web app': async ({ browser, call }) => {
    const cli = browser();
    const pair = () =>
      call('createCliPairingCode', async ({ OIDCService }) =>
        (await OIDCService.initialize()).createCliPairingCode('user_a'),
      );
    const redeem = (code: string) =>
      cli.send('/oidc/token', {
        form: { client_id: 'lobehub-cli', device_code: code, grant_type: GRANT_TYPE },
      });

    const { code } = await pair();
    const tokens = tokensOf(await redeem(code));
    await cli.send('/oidc/me', { headers: { authorization: `Bearer ${tokens.access_token}` } });
    await redeem(code);
    await refresh(cli, tokens.refresh_token, { client_id: 'lobehub-cli' });

    // A second one, for another machine.
    await redeem((await pair()).code);
  },
  'a link brings the code': async ({ browser }) => {
    const cli = browser();
    const b = browser('user_a');
    const started = await start(cli);
    const opened = await b.send(
      `/oidc/device?user_code=${encodeURIComponent(userCodeOf(started).toLowerCase())}`,
    );
    const shown = await b.submitForm(opened);
    await b.send('/oidc/device', {
      form: { confirm: '1', user_code: userCodeOf(started), xsrf: secretOf(shown) },
    });
    await poll(cli, started);
  },
  'the user refuses': async ({ browser }) => {
    const cli = browser();
    const b = browser('user_a');
    const first = await start(cli);
    await confirm(b, userCodeOf(first), { abort: 'yes' });
    await poll(cli, first);
    await poll(cli, first);

    const second = await start(cli);
    await answerPages(b, await goOn(b, await confirm(b, userCodeOf(second))), 'deny');
    await poll(cli, second);
  },
  'mistakes on the page': async ({ browser, pool }) => {
    const cli = browser();
    const b = browser('user_a');
    const started = await start(cli);
    await b.send('/oidc/device', { form: { user_code: 'X' } });
    const failed = await b.send('/oidc/device', { form: { user_code: 'X', xsrf: 'wrong' } });
    await b.send('/oidc/device', { form: { xsrf: secretOf(failed) } });
    const again = await b.send('/oidc/device');
    const missing = await b.send('/oidc/device', {
      form: { user_code: 'BCDF-GHJ<', xsrf: secretOf(again) },
    });
    await b.send('/oidc/device', {
      form: [
        ['xsrf', secretOf(missing)],
        ['user_code', 'a'],
        ['user_code', 'b'],
      ],
    });
    await b.send('/oidc/device', { json: { user_code: 'a' } });
    await b.send('/oidc/device/unknown');
    await b.send('/oidc/device/auth');

    await pool.query(
      `UPDATE oidc_device_codes SET expires_at = now() - interval '1 minute',
        data = jsonb_set(data, '{exp}', to_jsonb(extract(epoch from now())::int - 60))`,
    );
    await confirm(b, userCodeOf(started));
    await poll(cli, started);
  },
  'nobody signed in': async ({ browser }) => {
    const cli = browser();
    const b = browser();
    const started = await start(cli);
    const asked = await goOn(b, await confirm(b, userCodeOf(started)));
    await confirm(b, userCodeOf(started));
    b.userId = 'user_b';
    await answerPages(b, asked);
    await poll(cli, started);
  },
  'another account in the same browser': async ({ browser }) => {
    const cli = browser();
    const b = browser('user_a');
    const first = await start(cli);
    await answerPages(b, await goOn(b, await confirm(b, userCodeOf(first))));
    b.userId = 'user_b';
    const second = await start(cli, { scope: 'openid profile' });
    await answerPages(b, await goOn(b, await confirm(b, userCodeOf(second))));
    await poll(cli, second);
    await poll(cli, first);
  },
  'requests that are refused': async ({ browser }) => {
    const cli = browser();
    await start(cli, { client_id: 'nobody' });
    await start(cli, { client_id: 'lobehub-desktop' });
    await start(cli, { scope: 'openid world' });
    await start(cli, { scope: 'openid "' });
    await start(cli, { resource: 'https://evil.test/' });
    await start(cli, { max_age: 'x' });
    await start(cli, { max_age: '0' });
    await start(cli, { max_age: '10' });
    await start(cli, { request: 'x' });
    await start(cli, { registration: 'x' });
    await start(cli, { id_token_hint: 'x' });
    await start(cli, { nonce: 'n', scope: 'profile' });
    await start(cli, { acr_values: 'a b', nonce: 'n', prompt: 'login', ui_locales: 'zh' });
    await start(cli, { client_secret: 'x' });
    await cli.send('/oidc/device/auth', { form: {} });
    await cli.send('/oidc/device/auth', { json: {} });
    await cli.send('/oidc/device/auth', { method: 'POST' });
    await cli.send('/oidc/device/auth', { form: { client_id: 'lobehub-cli' } });
    await cli.send('/oidc/device/auth', {
      form: [
        ['client_id', 'lobehub-cli'],
        ['scope', 'openid'],
        ['scope', 'profile'],
      ],
    });
    await cli.send('/oidc/token', { form: { client_id: 'lobehub-cli', grant_type: GRANT_TYPE } });
    await cli.send('/oidc/token', {
      form: { client_id: 'lobehub-cli', device_code: 'x', grant_type: GRANT_TYPE },
    });
  },
};

describeParity('device', scenarios);
