import { isManagedCredentialEnv } from '@lobechat/local-file-shell/managed-credential-env';
import { readBlobWithLimit } from '@lobechat/utils/readBlobWithLimit';

import { isVaultFileWireEntry, type VaultFileWireEntry } from './vaultFiles/store';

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
  maxBytes = 512 * 1024,
): Promise<unknown> => {
  const response = await send(new URL(path, `${serverUrl}/`), {
    body: JSON.stringify(body),
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...headers },
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(REDEEM_TIMEOUT_MS),
  });
  if (!response.ok || response.redirected) return;
  const blob = await readBlobWithLimit(response, maxBytes);
  return JSON.parse(await blob.text());
};

const validEnv = (env: unknown) => (isManagedCredentialEnv(env) ? env : undefined);

const AGENT_ENV_KEY_PATTERN = /^[A-Z_a-z]\w*$/;
const MAX_AGENT_ENV_KEYS = 128;
const MAX_AGENT_ENV_VALUE_LENGTH = 8192;

const validAgentEnv = (raw: unknown): Record<string, string> | undefined => {
  if (raw === null || typeof raw !== 'object') return undefined;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== null && proto !== Object.prototype) return undefined;
  const entries = Object.entries(raw);
  if (entries.length === 0 || entries.length > MAX_AGENT_ENV_KEYS) return undefined;
  const ok = entries.every(
    ([name, value]) =>
      name.length <= 128 &&
      AGENT_ENV_KEY_PATTERN.test(name) &&
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= MAX_AGENT_ENV_VALUE_LENGTH &&
      !value.includes('\0'),
  );
  return ok ? (raw as Record<string, string>) : undefined;
};

export interface HandExecEnvPayload {
  agentEnv?: Record<string, string>;
  credentials?: Record<string, string>;
}

const validHandExecEnv = (raw: unknown): HandExecEnvPayload | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as { agentEnv?: unknown; credentials?: unknown };
  const agentEnv = validAgentEnv(obj.agentEnv);
  const credentials = validEnv(obj.credentials);
  if (!agentEnv && !credentials) return undefined;
  return {
    ...(agentEnv ? { agentEnv } : {}),
    ...(credentials ? { credentials } : {}),
  };
};

/**
 * Redeems a Brain-Hand exec env ticket on a managed cloud Hand device using the Hand's own
 * managed device JWT. Never leaks secrets onto the Brain.
 */
export const redeemManagedHandExecEnv = async (
  request: RedeemRequest,
): Promise<HandExecEnvPayload | undefined> => {
  const origin = URL.parse(request.serverUrl);
  if (origin?.protocol !== 'https:' || origin.username || origin.password) return;
  try {
    const answer = await post(
      request,
      'api/device/managed/run-credentials',
      { ...request.headers, Authorization: `Bearer ${request.token}` },
      { ticket: request.ticket },
    );
    return validHandExecEnv(answer);
  } catch {
    // Fetch and JSON diagnostics may carry plaintext; never attach a cause or log.
  }
};

/**
 * Redeems a Brain-Hand exec env ticket on a Hand computer the requester connected themselves,
 * presenting the requester's own OIDC login token.
 */
export const redeemOwnHandExecEnv = async (
  request: RedeemRequest,
): Promise<HandExecEnvPayload | undefined> => {
  const origin = URL.parse(request.serverUrl);
  if (!origin || origin.username || origin.password) return;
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
    )) as { result?: { data?: { json?: unknown } } } | undefined;
    return validHandExecEnv(answer?.result?.data?.json);
  } catch {
    // As above: never attach a cause or log.
  }
};

export interface RedeemedOwnCredentialCommand {
  command: string;
  cwd?: string;
  env: Record<string, string>;
  files?: VaultFileWireEntry[];
  operationId?: string;
  sandbox: boolean;
  sandboxNetwork: boolean;
}

const isPlainEmptyObject = (value: unknown): value is Record<string, string> => {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === null || proto === Object.prototype) && Object.keys(value).length === 0;
};

const validOwnCredentialCommand = (raw: unknown): RedeemedOwnCredentialCommand | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== null && proto !== Object.prototype) return undefined;
  const obj = raw as Record<string, unknown>;
  const allowedKeys = new Set([
    'command',
    'cwd',
    'env',
    'files',
    'operationId',
    'sandbox',
    'sandboxNetwork',
  ]);
  if (Object.keys(obj).some((key) => !allowedKeys.has(key))) return undefined;
  if (typeof obj.command !== 'string' || obj.command.length === 0 || obj.command.length > 32_768)
    return undefined;
  if (
    obj.cwd !== undefined &&
    (typeof obj.cwd !== 'string' || obj.cwd.length === 0 || obj.cwd.length > 4096)
  )
    return undefined;
  if (typeof obj.sandbox !== 'boolean' || typeof obj.sandboxNetwork !== 'boolean') return undefined;
  if (
    obj.operationId !== undefined &&
    (typeof obj.operationId !== 'string' ||
      obj.operationId.length === 0 ||
      obj.operationId.length > 128)
  )
    return undefined;

  let files: VaultFileWireEntry[] | undefined;
  if (obj.files !== undefined) {
    if (!Array.isArray(obj.files) || obj.files.length === 0 || obj.files.length > 16)
      return undefined;
    if (!obj.files.every(isVaultFileWireEntry)) return undefined;
    files = obj.files;
  }

  const env = isManagedCredentialEnv(obj.env)
    ? obj.env
    : files && isPlainEmptyObject(obj.env)
      ? {}
      : undefined;
  if (!env) return undefined;

  return {
    command: obj.command,
    ...(obj.cwd ? { cwd: obj.cwd } : {}),
    env,
    ...(files ? { files } : {}),
    ...(obj.operationId ? { operationId: obj.operationId } : {}),
    sandbox: obj.sandbox,
    sandboxNetwork: obj.sandboxNetwork,
  };
};

/**
 * Redeems one approved credential command on a remote computer the requester
 * connected themselves, presenting the requester's own OIDC login token.
 */
export const redeemOwnCredentialCommand = async (
  request: RedeemRequest,
): Promise<RedeemedOwnCredentialCommand | undefined> => {
  const origin = URL.parse(request.serverUrl);
  if (!origin || origin.username || origin.password) return;
  if (
    origin.protocol !== 'https:' &&
    !(origin.protocol === 'http:' && LOOPBACK_HOSTS.has(origin.hostname))
  )
    return;
  try {
    const answer = (await post(
      request,
      'trpc/lambda/device.redeemCredentialCommand',
      { ...request.headers, 'Oidc-Auth': request.token },
      { json: { ticket: request.ticket } },
      2 * 1024 * 1024,
    )) as { result?: { data?: { json?: unknown } } } | undefined;
    return validOwnCredentialCommand(answer?.result?.data?.json);
  } catch {
    // Fetch and JSON diagnostics may carry plaintext; never attach a cause or log.
  }
};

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

const buildCredentialSpawnEnv = (
  env: Record<string, string>,
  inherited: Record<string, string | undefined> = {},
): Record<string, string> => {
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
  return buildCredentialSpawnEnv(Object.fromEntries(entries), inherited);
};

/**
 * The child env for redeemed credentials injected into a Brain-Hand Hand command (`lh device exec`).
 * Unlike a co-located agent run, the Hand runs user commands rather than the Brain CLI login, so
 * no provider login keys are stripped while GitHub git/gh helpers and output masking still apply.
 */
export const handExecCredentialSpawnEnv = (
  credentials: Record<string, string> | undefined,
  inherited: Record<string, string | undefined> = {},
): Record<string, string> => {
  const entries = Object.entries(credentials ?? {});
  if (entries.length === 0) return {};
  return buildCredentialSpawnEnv(Object.fromEntries(entries), inherited);
};
