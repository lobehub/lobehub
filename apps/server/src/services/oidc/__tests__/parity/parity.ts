import { exportJWK, generateKeyPair } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TOKEN_TYPES } from '@/libs/oidc-provider/issueToken';

import { Browser, type Exchange } from './browser';
import { openDatabase, type ParityDatabase } from './database';
import { buildGoService, freePort, startGoService } from './goService';
import { type MainService, startMainService } from './mainService';
import { Normalizer } from './normalize';

export const APP_URL = 'https://lobehub.test';
export const SERVICE_TOKEN = 'main-service-credential-of-32-characters';
const HOST_TOKEN = 'oidc-service-credential-of-32-characters';

export interface World {
  /** Opens a browser, signed in to the web app as `userId`. */
  browser: (userId?: string) => Browser;
  /** Asks the main service for something that no browser can. The answer is compared, too. */
  call: <T>(name: string, ask: (service: MainService) => Promise<T>) => Promise<T>;
  /** Encrypts a client secret the way the database keeps it. */
  encrypt: (secret: string) => Promise<string>;
  pool: Pool;
}

export type Scenario = (world: World) => Promise<void>;

/** Who answers the nth request of a scenario. Mixing them proves that they share their state. */
const MODES = {
  'Go': () => 1,
  'Go and Node in turn': (index: number) => (index + 1) % 2,
  'Node and Go in turn': (index: number) => index % 2,
};

export interface ParityOptions {
  env?: Record<string, string>;
}

/**
 * Rewrites an answer of Node to what Go answers on purpose. Everything that is not listed here has
 * to be the same.
 */
const deliberate = (exchange: Exchange): Exchange => {
  if (!exchange.setCookie.length && !Object.keys(exchange.headers).length) return exchange;
  const text = JSON.stringify(exchange)
    // Go accepts this kind of key under its usual name, `EdDSA`.
    .replaceAll('"Ed25519",', '')
    .replaceAll('algs=\\"ES256 Ed25519 EdDSA\\"', 'algs=\\"ES256 EdDSA\\"')
    // No app can register for back-channel logout.
    .replaceAll(/"backchannel_logout(_session)?_supported":true,/g, '')
    // The endpoint does not exist. The library writes it down even when it is off.
    .replaceAll(/"pushed_authorization_request_endpoint":"[^"]+",/g, '');
  return JSON.parse(text);
};

/**
 * Runs every scenario against the provider built into the main service, and then against the Go
 * service behind the main service. Answers, cookies and stored rows have to be the same.
 */
export const describeParity = (
  name: string,
  scenarios: Record<string, Scenario>,
  { env: extra = {} }: ParityOptions = {},
) => {
  const serverUrl = process.env.OIDC_PARITY_DATABASE_URL;

  describe.skipIf(!serverUrl)(`${name}: Go answers as Node does`, () => {
    let database: ParityDatabase;
    let services: MainService[] = [];
    let go: Awaited<ReturnType<typeof startGoService>>;

    beforeAll(async () => {
      database = await openDatabase(serverUrl!, `oidc_parity_${name.replaceAll(/\W+/g, '_')}`);
      const { privateKey } = await generateKeyPair('RS256', { extractable: true });
      const jwk = { ...(await exportJWK(privateKey)), alg: 'RS256', kid: 'key-1', use: 'sig' };
      const env = {
        APP_URL,
        AUTH_SECRET: 'x'.repeat(32),
        JWKS_KEY: JSON.stringify({ keys: [jwk] }),
        KEY_VAULTS_SECRET: Buffer.alloc(32, 7).toString('base64'),
        OIDC_ENABLE_API_SCOPES: '1',
        OIDC_ENABLE_CLIENT_CREDENTIALS: '1',
        OIDC_ENABLE_DYNAMIC_REGISTRATION: '1',
        ...extra,
      };
      const port = await freePort();
      const node = await startMainService(database.db, env);
      const forwarding = await startMainService(database.db, {
        ...env,
        OIDC_SERVICE_HOST_TOKEN: HOST_TOKEN,
        OIDC_SERVICE_TOKEN: SERVICE_TOKEN,
        OIDC_SERVICE_TOKEN_TYPES: Object.keys(TOKEN_TYPES).join(','),
        OIDC_SERVICE_URL: `http://127.0.0.1:${port}`,
      });
      services = [node, forwarding];
      go = await startGoService(buildGoService(), port, {
        ...env,
        DATABASE_URL: database.serviceUrl,
        OIDC_HOST_TOKEN: HOST_TOKEN,
        OIDC_HOST_URL: `${forwarding.origin}/api/oidc-host`,
        OIDC_SERVICE_TOKENS: `lobehub=${SERVICE_TOKEN}`,
      });
    }, 180_000);

    afterAll(async () => {
      await go?.stop();
      await Promise.all(services.map((it) => it.close()));
      await database?.close();
    });

    const run = async (scenario: Scenario, serviceOf: (index: number) => number) => {
      await database.reset();
      await database.pool.query(
        `INSERT INTO users (id, email, full_name, email_verified) VALUES
          ('user_a', 'a@example.com', 'Ann A', true), ('user_b', 'b@example.com', NULL, false)`,
      );
      const log: Exchange[] = [];
      const browser = (userId?: string) =>
        new Browser(() => services[serviceOf(log.length)].origin, userId, log);
      const call: World['call'] = async (name, ask) => {
        const answer = await ask(services[serviceOf(log.length)]);
        log.push({ body: answer, headers: {}, request: name, setCookie: [], status: 200 });
        return answer;
      };
      await scenario({ browser, call, encrypt: services[0].encrypt, pool: database.pool });

      const normalizer = new Normalizer();
      return {
        log: log.map((it) => normalizer.exchange(deliberate(it))),
        rows: normalizer.rows(await database.dump()),
      };
    };

    describe.each(Object.entries(scenarios))('%s', (_, scenario) => {
      let expected: Awaited<ReturnType<typeof run>>;
      beforeAll(async () => {
        expected = await run(scenario, () => 0);
      }, 60_000);

      it.each(Object.entries(MODES))(
        '%s',
        async (_mode, serviceOf) => {
          const from = go.logs.length;
          try {
            expect(await run(scenario, serviceOf)).toEqual(expected);
          } catch (error) {
            const logs = go.logs.slice(from).join('');
            if (error instanceof Error && logs)
              error.message += `\n\nThe Go service said:\n${logs}`;
            throw error;
          }
        },
        60_000,
      );
    });
  });
};
