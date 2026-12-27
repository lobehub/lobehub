import {
  DEVICE_AGENT_ENV_INTERNAL_KEYS,
  isBlockedDeviceAgentEnvKey,
} from '@lobechat/heterogeneous-agents';

export interface ConfigDirSpec {
  defaultPath: string;
  envKey: string;
}

export const CONFIG_DIR_SPECS: Partial<Record<string, ConfigDirSpec>> = {
  'claude-code': { defaultPath: '~/.claude', envKey: 'CLAUDE_CONFIG_DIR' },
  'codex': { defaultPath: '~/.codex', envKey: 'CODEX_HOME' },
};

export const CODING_PLAN_MANAGED_ENV: Partial<Record<string, readonly string[]>> = {
  'claude-code': ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'],
  'codex': ['OPENAI_BASE_URL', 'OPENAI_API_KEY'],
};

export const stripUndefinedEnv = (
  env: Record<string, string | undefined>,
): Record<string, string> => {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') next[key] = value;
  }
  return next;
};

/**
 * Filter `heterogeneousProvider.env` down to user-editable custom env pairs,
 * omitting internal keys, the provider's dedicated config-dir key, and Coding Plan keys.
 */
export const extractCustomEnvEntries = ({
  env,
  isCodingPlan,
  providerType,
}: {
  env?: Record<string, string | undefined>;
  isCodingPlan: boolean;
  providerType: string;
}): Array<[string, string]> => {
  if (!env) return [];
  const configDirKey = CONFIG_DIR_SPECS[providerType]?.envKey;
  const managedKeys = new Set(isCodingPlan ? (CODING_PLAN_MANAGED_ENV[providerType] ?? []) : []);

  return Object.entries(env).filter((entry): entry is [string, string] => {
    const [key, value] = entry;
    if (!key.trim() || typeof value !== 'string' || !value.trim()) return false;
    if (DEVICE_AGENT_ENV_INTERNAL_KEYS.has(key)) return false;
    if (configDirKey && key === configDirKey) return false;
    if (managedKeys.has(key)) return false;
    return true;
  });
};

export type EnvEntryValidationError =
  | { code: 'emptyKey' }
  | { code: 'emptyValue' }
  | { code: 'invalidKey' }
  | { code: 'managedByPlan'; key: string }
  | { code: 'reservedKey'; key: string }
  | { code: 'useConfigDir'; key: string };

/** Validate a user-entered env key/value pair before saving to `heterogeneousProvider.env`. */
export const validateCustomEnvEntry = ({
  isCodingPlan,
  key: rawKey,
  providerType,
  value: rawValue,
}: {
  isCodingPlan: boolean;
  key: string;
  providerType: string;
  value: string;
}): EnvEntryValidationError | null => {
  const key = rawKey.trim();
  const value = rawValue.trim();

  if (!key) return { code: 'emptyKey' };
  if (!/^[A-Z_a-z]\w*$/.test(key)) return { code: 'invalidKey' };

  const configDirKey = CONFIG_DIR_SPECS[providerType]?.envKey;
  if (configDirKey && key === configDirKey) return { code: 'useConfigDir', key };

  const managedKeys = isCodingPlan ? (CODING_PLAN_MANAGED_ENV[providerType] ?? []) : [];
  if (managedKeys.includes(key)) return { code: 'managedByPlan', key };

  if (isBlockedDeviceAgentEnvKey(key)) return { code: 'reservedKey', key };
  if (!value) return { code: 'emptyValue' };

  return null;
};

/** Compute the updated `heterogeneousProvider.env` after editing the Config Directory. */
export const buildNextConfigDirEnv = ({
  currentEnv,
  nextRaw,
  providerType,
}: {
  currentEnv: Record<string, string | undefined>;
  nextRaw: string;
  providerType: string;
}): { changed: boolean; env: Record<string, string> } => {
  const spec = CONFIG_DIR_SPECS[providerType];
  const base = stripUndefinedEnv(currentEnv);
  if (!spec) return { changed: false, env: base };

  const prev = base[spec.envKey]?.trim() ?? '';
  const trimmed = nextRaw.trim();
  const nextValue = trimmed === spec.defaultPath ? '' : trimmed;
  if (nextValue === prev) return { changed: false, env: base };

  const env = { ...base };
  if (nextValue) {
    env[spec.envKey] = nextValue;
  } else {
    delete env[spec.envKey];
  }
  return { changed: true, env };
};
