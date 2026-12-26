import { CLAUDE_CODE_ENTRYPOINT_ENV } from './adapters/claudeCode/entrypoint';

/**
 * Sandbox-only and dedicated-field env keys stored on `heterogeneousProvider.env`
 * that must not be forwarded as generic device env vars or shown in the custom env list.
 */
export const DEVICE_AGENT_ENV_INTERNAL_KEYS = new Set([
  'CLAUDE_CODE_CRED_KEY',
  CLAUDE_CODE_ENTRYPOINT_ENV,
  'GITHUB_CRED_KEY',
  'GITHUB_REPOS',
]);

/**
 * Host process / loader / runtime-identity env keys that agent config must never override
 * when spawning a CLI on a device.
 */
const BLOCKED_DEVICE_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'HOME',
  'NODE_COMPILE_CACHE',
  'NODE_OPTIONS',
  'PATH',
  'SHELL',
  'USER',
]);

const BLOCKED_DEVICE_ENV_PREFIXES = ['DYLD_', 'LD_', 'LOBEHUB_'];

const SECRET_ENV_KEY_PATTERN = /(?:AUTH|CREDENTIAL|KEY|PASS|PASSWORD|SECRET|TOKEN)(?:$|_)/i;

/** Whether an env key likely holds a secret and should be masked by default in the UI. */
export const isSecretEnvKey = (key: string): boolean => SECRET_ENV_KEY_PATTERN.test(key);

/** Whether an env key is forbidden from being forwarded from agent config to a device spawn. */
export const isBlockedDeviceAgentEnvKey = (key: string): boolean =>
  DEVICE_AGENT_ENV_INTERNAL_KEYS.has(key) ||
  BLOCKED_DEVICE_ENV_KEYS.has(key) ||
  BLOCKED_DEVICE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));

/**
 * Filter `heterogeneousProvider.env` down to safe, non-empty agent-configured env vars
 * (such as `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and user-defined variables) suitable for
 * forwarding to a device run. Returns `undefined` when nothing remains.
 *
 * `excludeKeys` drops the keys that would outrank the credential selected for the run, so
 * an API key in the agent's env cannot authenticate (and bill) in its place.
 */
export const sanitizeDeviceAgentEnv = (
  env?: Record<string, string | undefined>,
  excludeKeys: readonly string[] = [],
): Record<string, string> | undefined => {
  if (!env) return undefined;

  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(env)) {
    const key = rawKey.trim();
    if (!key || isBlockedDeviceAgentEnvKey(key) || excludeKeys.includes(key)) continue;
    if (typeof rawValue !== 'string') continue;
    const value = rawValue.trim();
    if (!value) continue;
    result[key] = value;
  }

  return Object.keys(result).length > 0 ? result : undefined;
};
