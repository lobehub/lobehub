import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Browser, type Exchange } from './browser';
import { type MainService, startMainService } from './mainService';
import { Normalizer } from './normalize';
import { startServices } from './services';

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
    let running: Awaited<ReturnType<typeof startServices>>;
    let node: MainService;

    beforeAll(async () => {
      // The provider in Node has no domain of its own, and new apps would only use it.
      running = await startServices(serverUrl!, name, { OIDC_PUBLIC_URL: '', ...extra });
      node = await startMainService(running.database.db, running.env);
    }, 180_000);

    afterAll(async () => {
      await node?.close();
      await running?.stop();
      // Dropping a database makes the server write everything to disk first.
    }, 180_000);

    const run = async (scenario: Scenario, serviceOf: (index: number) => number) => {
      const { database, main } = running;
      const services = [node, main];
      await database.reset();
      const log: Exchange[] = [];
      const browser = (userId?: string) =>
        new Browser(() => services[serviceOf(log.length)].origin, userId, log);
      const call: World['call'] = async (name, ask) => {
        const answer = await ask(services[serviceOf(log.length)]);
        log.push({ body: answer, headers: {}, request: name, setCookie: [], status: 200 });
        return answer;
      };
      await scenario({ browser, call, encrypt: node.encrypt, pool: database.pool });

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
          const from = running.go.logs.length;
          try {
            expect(await run(scenario, serviceOf)).toEqual(expected);
          } catch (error) {
            const logs = running.go.logs.slice(from).join('');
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
