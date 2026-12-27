/**
 * Where LobeHub's own clients find the OIDC endpoints of the server they are connected to. Shared
 * by the desktop main process and the CLI, which bring their own `fetch`.
 */

const GLOBAL_CONFIG_PATH = '/trpc/lambda/config.getGlobalConfig';

/** The address is an improvement, not a requirement: do not make a sign-in wait for it. */
const LOOKUP_TIMEOUT_MS = 5000;

/** A usable address, or `undefined`. Tokens go there, so it must not be less secure than the server. */
const normalize = (value: unknown, serverUrl: string) => {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    const secure = url.protocol === 'https:';
    if (!secure && (url.protocol !== 'http:' || new URL(serverUrl).protocol === 'https:')) return;
    if (url.username || url.password || url.search || url.hash) return;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
};

/**
 * The base of the endpoints `/auth`, `/token` and `/device/auth`, without a slash at the end: the
 * address that the server names (`serverConfig.oidcPublicUrl`), else `/oidc` of the server itself.
 *
 * Never throws. A server that does not answer, or one that is too old to know the field, still
 * answers at `/oidc`, and a login can be renewed at either address.
 */
export const resolveOidcBaseUrl = async (
  serverUrl: string,
  fetch: (
    url: string,
    init: { headers: Record<string, string>; signal: AbortSignal },
  ) => Promise<Response>,
): Promise<string> => {
  const server = serverUrl.replace(/\/+$/, '');
  try {
    const response = await fetch(`${server}${GLOBAL_CONFIG_PATH}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (response.ok) {
      // tRPC with superjson: `{ result: { data: { json, meta? } } }`.
      const body = (await response.json()) as {
        result?: { data?: { json?: { serverConfig?: { oidcPublicUrl?: unknown } } } };
      } | null;
      const named = normalize(body?.result?.data?.json?.serverConfig?.oidcPublicUrl, server);
      if (named) return named;
    }
  } catch {
    // The request of the caller itself says what is wrong with the server.
  }
  return `${server}/oidc`;
};
