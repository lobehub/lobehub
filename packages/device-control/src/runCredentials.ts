import { isManagedCredentialEnv } from '@lobechat/local-file-shell/managed-credential-env';
import { readBlobWithLimit } from '@lobechat/utils/readBlobWithLimit';

/** Names of the env variables whose values must not leave the device, comma separated. */
export const MASKED_ENV = 'LOBEHUB_MASKED_ENV';

/** What each agent signs in with: a credential meant for its work must not replace its login. */
const AGENT_LOGIN_ENV: Record<string, string[]> = {
  'claude-code': ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
  'codex': ['CODEX_API_KEY', 'OPENAI_API_KEY'],
  'copilot': ['GITHUB_TOKEN'],
  'cursor': ['CURSOR_API_KEY'],
  'droid': ['FACTORY_API_KEY'],
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** Leaves the server time to read the vault, within the gateway's dispatch deadline. */
const REDEEM_TIMEOUT_MS = 5000;

interface RedeemRequest {
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  headers?: Record<string, string>;
  serverUrl: string;
  ticket: string;
  /** The device's or the person's own login token, never the run's. */
  token: string;
}

const post = async (
  { fetch: send = fetch, serverUrl }: RedeemRequest,
  path: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> => {
  const response = await send(new URL(path, `${serverUrl}/`), {
    body: JSON.stringify(body),
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...headers },
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(REDEEM_TIMEOUT_MS),
  });
  if (!response.ok) return;
  const blob = await readBlobWithLimit(response, 512 * 1024);
  return JSON.parse(await blob.text());
};

const validEnv = (env: unknown) => (isManagedCredentialEnv(env) ? env : undefined);

/**
 * Redeems the ticket sent with an agent run for the credentials its requester allowed, on a
 * managed cloud computer, which presents its own identity. Any failure leaves the run without them.
 */
export const redeemManagedRunCredentials = async (
  request: RedeemRequest,
): Promise<Record<string, string> | undefined> => {
  const origin = URL.parse(request.serverUrl);
  if (origin?.protocol !== 'https:' || origin.username || origin.password) return;
  try {
    const answer = (await post(
      request,
      'api/device/managed/run-credentials',
      { ...request.headers, Authorization: `Bearer ${request.token}` },
      { ticket: request.ticket },
    )) as { env?: unknown } | undefined;
    return validEnv(answer?.env);
  } catch {
    // Fetch and JSON diagnostics may carry plaintext; never attach a cause or log.
  }
};

/**
 * The same on a computer the requester connected themselves: it presents the person's own login,
 * and the server hands over only that person's own credentials for a run they started there.
 */
export const redeemOwnRunCredentials = async (
  request: RedeemRequest,
): Promise<Record<string, string> | undefined> => {
  const origin = URL.parse(request.serverUrl);
  if (!origin || origin.username || origin.password) return;
  // Plain http only to a server on this very machine (local development, self-hosting).
  if (
    origin.protocol !== 'https:' &&
    !(origin.protocol === 'http:' && LOOPBACK_HOSTS.has(origin.hostname))
  )
    return;
  try {
    const answer = (await post(
      request,
      'trpc/lambda/device.redeemRunCredentials',
      { ...request.headers, 'Oidc-Auth': request.token },
      { json: { ticket: request.ticket } },
    )) as { result?: { data?: { json?: { env?: unknown } } } } | undefined;
    return validEnv(answer?.result?.data?.json?.env);
  } catch {
    // As above: never attach a cause or log.
  }
};

/**
 * The child env for redeemed credentials: the variables themselves, the list `lh hetero exec`
 * masks in the run's output, and for GitHub a git credential helper that reads the variable, so
 * nothing is written to the device's disk or git config.
 */
export const runCredentialSpawnEnv = (
  agentType: string,
  credentials: Record<string, string> | undefined,
  inherited: Record<string, string | undefined> = {},
): Record<string, string> => {
  const login = AGENT_LOGIN_ENV[agentType] ?? [];
  const entries = Object.entries(credentials ?? {}).filter(([name]) => !login.includes(name));
  if (entries.length === 0) return {};
  const env = Object.fromEntries(entries);
  const result: Record<string, string> = { ...env, [MASKED_ENV]: Object.keys(env).join(',') };
  if (!env.GITHUB_TOKEN) return result;

  // An empty helper first drops the ones configured on the device.
  const helper =
    '!f() { test "$1" = get && echo username=x-access-token && echo "password=$GITHUB_TOKEN"; }; f';
  const start = Number.parseInt(inherited.GIT_CONFIG_COUNT ?? '', 10) || 0;
  for (const [offset, value] of ['', helper].entries()) {
    result[`GIT_CONFIG_KEY_${start + offset}`] = 'credential.https://github.com.helper';
    result[`GIT_CONFIG_VALUE_${start + offset}`] = value;
  }
  result.GIT_CONFIG_COUNT = String(start + 2);
  // `gh` prefers GH_TOKEN, which an inherited one would win with.
  result.GH_TOKEN = env.GITHUB_TOKEN;
  return result;
};
