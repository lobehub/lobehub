import { execFile } from 'node:child_process';
import process from 'node:process';
import { promisify } from 'node:util';

import RemoteServerConfigCtr from '@/controllers/RemoteServerConfigCtr';
import type { App } from '@/core/App';
import { resolveCliScript } from '@/modules/cliEmbedding';
import { buildProxyEnv } from '@/modules/networkProxy/envBuilder';
import { type SocksHttpBridge, startSocksHttpBridge } from '@/modules/networkProxy/socksHttpBridge';

/**
 * Proxy variables Node's env-proxy mode reads. Lowercase takes precedence
 * (`http_proxy || HTTP_PROXY`), so both cases must be set — or cleared — for
 * the in-app proxy to win over whatever the desktop process inherited.
 */
const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'] as const;

const withProxyEnv = (
  base: NodeJS.ProcessEnv,
  proxyEnv: Record<string, string>,
): NodeJS.ProcessEnv => {
  if (Object.keys(proxyEnv).length === 0) return { ...base };

  const env: NodeJS.ProcessEnv = { ...base, NODE_USE_ENV_PROXY: '1' };
  for (const key of PROXY_ENV_KEYS) {
    const value = proxyEnv[key];
    for (const name of [key, key.toLowerCase()]) {
      if (value === undefined) delete env[name];
      else env[name] = value;
    }
  }
  return env;
};

/**
 * Runs `use` with the environment the embedded `lh` needs to act as the signed-in
 * user through the in-app proxy.
 *
 * The in-app proxy only covers the main process's undici dispatcher; the CLI child
 * needs it as env, plus env-proxy mode so its fetch honours it. Env-proxy mode only
 * reads HTTP(S)_PROXY, so a SOCKS5 proxy is exposed to the child through a loopback
 * HTTP CONNECT bridge that lives as long as `use` runs. Without a desktop session,
 * `lh` falls back to its own stored login.
 */
export const withEmbeddedCliSession = async <T>(
  app: App,
  use: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> => {
  const proxyConfig = app.storeManager.get('networkProxy');
  const proxyEnv = buildProxyEnv(proxyConfig);
  let socksBridge: SocksHttpBridge | undefined;
  if (proxyEnv.ALL_PROXY && proxyConfig?.proxyType === 'socks5') {
    socksBridge = await startSocksHttpBridge(proxyConfig);
    delete proxyEnv.ALL_PROXY;
    proxyEnv.HTTP_PROXY = socksBridge.url;
    proxyEnv.HTTPS_PROXY = socksBridge.url;
  }

  try {
    const env = withProxyEnv(process.env, proxyEnv);
    env.ELECTRON_RUN_AS_NODE = '1';

    const remoteCtr = app.getController(RemoteServerConfigCtr);
    if (remoteCtr) {
      const [token, serverUrl] = await Promise.all([
        remoteCtr.getAccessToken(),
        remoteCtr.getRemoteServerUrl(),
      ]);
      if (token && serverUrl) {
        env.LOBEHUB_JWT = token;
        // An inherited agent-run JWT file would win over this fresh token.
        delete env.LOBEHUB_JWT_FILE;
        env.LOBEHUB_SERVER = serverUrl.replace(/\/$/, '');
      }
    }
    return await use(env);
  } finally {
    await socksBridge?.close();
  }
};

/**
 * One `lh` call: the CLI script on the app's own binary via `ELECTRON_RUN_AS_NODE=1`
 * (what the generated `lobehub` shell wrapper does), so nothing goes through a shell
 * and no PATH install is required. Rejects like `execFile` does.
 */
export const execEmbeddedCli = async (
  args: string[],
  options: { env: NodeJS.ProcessEnv; maxBuffer?: number; timeout: number },
): Promise<string> => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [resolveCliScript(), ...args],
    options,
  );
  return stdout;
};
