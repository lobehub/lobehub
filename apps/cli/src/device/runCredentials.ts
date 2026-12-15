import { isManagedCredentialEnv } from '@lobechat/local-file-shell/managed-credential-env';
import { readBlobWithLimit } from '@lobechat/utils/readBlobWithLimit';

import { cliClientHeaders } from '../constants/clientIdentity';
import { MASKED_ENV } from '../utils/secretMasker';

/** What each agent signs in with: a credential meant for its work must not replace its login. */
const AGENT_LOGIN_ENV: Record<string, string[]> = {
  'claude-code': ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
  'codex': ['CODEX_API_KEY', 'OPENAI_API_KEY'],
  'copilot': ['GITHUB_TOKEN'],
  'cursor': ['CURSOR_API_KEY'],
  'droid': ['FACTORY_API_KEY'],
};

/**
 * Redeems the ticket sent with an agent run for the credentials its requester allowed. Only a
 * managed device can: it presents its own identity. Any failure leaves the run without them.
 */
export const redeemRunCredentials = async (
  ticket: string,
  serverUrl: string,
  token: string,
): Promise<Record<string, string> | undefined> => {
  const origin = URL.parse(serverUrl);
  if (origin?.protocol !== 'https:' || origin.username || origin.password) return;
  try {
    const response = await fetch(new URL('api/device/managed/run-credentials', `${serverUrl}/`), {
      body: JSON.stringify({ ticket }),
      cache: 'no-store',
      headers: {
        ...cliClientHeaders,
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return;
    const blob = await readBlobWithLimit(response, 512 * 1024);
    const { env } = JSON.parse(await blob.text()) as { env?: unknown };
    return isManagedCredentialEnv(env) ? env : undefined;
  } catch {
    // Fetch and JSON diagnostics may carry plaintext; never attach a cause or log.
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
