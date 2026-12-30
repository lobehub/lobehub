import { AGENT_CREDENTIAL_ERROR_PREFIX } from '@lobechat/types';

const REDACTED = '[redacted]';

/** Secret values carried by agent-credential params, for scrubbing text. */
const secretValues = (params: unknown): string[] => {
  const secret = (params as { secret?: Record<string, unknown> } | null)?.secret;
  if (!secret || typeof secret !== 'object') return [];
  const values = [secret.token, secret.authJson, secret.tokenJson].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  // Codex auth.json and Antigravity tokenJson embed tokens; scrub each one on its own too.
  for (const json of [secret.authJson, secret.tokenJson]) {
    if (typeof json !== 'string') continue;
    try {
      const collect = (node: unknown) => {
        if (typeof node === 'string' && node.length >= 8) values.push(node);
        else if (node && typeof node === 'object') Object.values(node).forEach(collect);
      };
      collect(JSON.parse(json));
    } catch {
      // Unparseable input: the whole string is already listed.
    }
  }
  // Longest first, so a token inside the JSON is not half-replaced.
  return values.sort((a, b) => b.length - a.length);
};

/** Replace every secret value from `params` (and any extra secrets) found in `text`. */
export const scrubAgentCredentialText = (
  text: string,
  params: unknown,
  extraSecrets: string[] = [],
): string => {
  let scrubbed = text;
  for (const value of [...secretValues(params), ...extraSecrets]) {
    if (value) scrubbed = scrubbed.split(value).join(REDACTED);
  }
  return scrubbed;
};

/**
 * Rebuild an agent-credential failure without any secret in its message, so
 * the RPC error that travels back over the gateway (and lands in device and
 * server logs) never carries it. The prefix marks it as a device-side failure.
 */
export const toRedactedAgentCredentialError = (error: unknown, params: unknown): Error => {
  const message = scrubAgentCredentialText(
    error instanceof Error ? error.message : String(error),
    params,
  );
  return new Error(
    message.startsWith(AGENT_CREDENTIAL_ERROR_PREFIX)
      ? message
      : `${AGENT_CREDENTIAL_ERROR_PREFIX} ${message}`,
  );
};
