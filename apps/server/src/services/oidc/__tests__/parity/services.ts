import { createTestCa, createTlsDir } from '@lobechat/proto/tls.testHelper';
import { exportJWK, generateKeyPair } from 'jose';

import { openDatabase } from './database';
import { freePort, goBuild, startGoService } from './goService';
import { startMainService } from './mainService';

export const APP_URL = 'https://lobehub.test';
/** The domain of the OIDC service itself. */
export const DIRECT_URL = 'https://id.test';

export const SERVICE_TOKEN = 'main-service-credential-of-32-characters';
const HOST_TOKEN = 'oidc-service-credential-of-32-characters';

interface Ways {
  go: Record<string, string>;
  main: Record<string, string>;
  /** Where the port for tokens would be, when the service listens elsewhere. */
  unused?: number;
}

const withTokens = (port: number): Ways => ({
  go: { OIDC_HOST_TOKEN: HOST_TOKEN, OIDC_SERVICE_TOKENS: `lobehub=${SERVICE_TOKEN}` },
  main: {
    INTERNAL_RPC_PORT: '3313',
    INTERNAL_RPC_TOKENS: `oidc=${HOST_TOKEN}`,
    OIDC_SERVICE_TOKEN: SERVICE_TOKEN,
    OIDC_SERVICE_URL: `http://127.0.0.1:${port}`,
  },
});

const withCertificates = async (port: number): Promise<Ways> => {
  const ca = await createTestCa();
  const [metrics, unused] = [await freePort(), await freePort()];
  return {
    go: {
      INTERNAL_TLS_DIR: createTlsDir(await ca.production('oidc'), ca),
      INTERNAL_TLS_PORT: String(port),
      OIDC_METRICS_ADDR: `127.0.0.1:${metrics}`,
    },
    main: {
      INTERNAL_TLS_DIR: createTlsDir(await ca.production('lobehub'), ca),
      OIDC_SERVICE_URL: `https://localhost:${port}`,
    },
    unused,
  };
};

/** Starts the Go service, and the main service that uses it, on a database of their own. */
export const startServices = async (
  serverUrl: string,
  name: string,
  extra: Record<string, string> = {},
  { certificates = false } = {},
) => {
  const database = await openDatabase(serverUrl, `oidc_parity_${name.replaceAll(/\W+/g, '_')}`);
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
    OIDC_PUBLIC_URL: DIRECT_URL,
    ...extra,
  };
  const port = await freePort();
  // How the two know each other. The tokens are in no setting when they have certificates.
  const ways = certificates ? await withCertificates(port) : withTokens(port);
  const main = await startMainService(database.db, {
    ...env,
    // It gets the public keys from the service.
    JWKS_KEY: undefined,
    ...ways.main,
  });
  const publicPort = await freePort();
  const go = await startGoService(ways.unused ?? port, {
    ...env,
    DATABASE_URL: database.serviceUrl,
    OIDC_HOST_URL: main.internalOrigin,
    ...(env.OIDC_PUBLIC_URL && { OIDC_PUBLIC_ADDR: `127.0.0.1:${publicPort}` }),
    ...ways.go,
    ...(await goBuild.env()),
  });

  return {
    database,
    /** The settings that both implementations share. */
    env,
    go: { ...go, publicOrigin: `http://127.0.0.1:${publicPort}` },
    main,
    stop: async () => {
      await go.stop();
      await main.close();
      await database.close();
    },
  };
};

export type Services = Awaited<ReturnType<typeof startServices>>;
