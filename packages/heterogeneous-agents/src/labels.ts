import {
  CUSTOM_EXTERNAL_AGENT_TYPE,
  EXTERNAL_AGENT_CONFIGS,
  HETEROGENEOUS_AGENT_CONFIGS,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
} from './config';

/**
 * Display-name mapping for all heterogeneous agent types (local CLI, local
 * runtime, external agent).
 *
 * Keys mirror the registry keys in `registry.ts` (adapter type). UI layers
 * use this to render user-facing names (e.g. "Claude Code is running")
 * without knowing adapter-specific branding.
 * Add new types to HETEROGENEOUS_AGENT_CONFIGS, LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS
 * or EXTERNAL_AGENT_CONFIGS in config.ts to automatically include them here.
 */
export const HETEROGENEOUS_TYPE_LABELS: Record<string, string> = Object.fromEntries([
  ...HETEROGENEOUS_AGENT_CONFIGS.map((config) => [config.type, config.title]),
  ...LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map((config) => [config.type, config.title]),
  ...EXTERNAL_AGENT_CONFIGS.map((config) => [config.type, config.title]),
  // A registered external agent is named by its own agent row; this is the generic fallback.
  [CUSTOM_EXTERNAL_AGENT_TYPE, 'External Agent'],
]);

export const getHeterogeneousTypeLabel = (type?: string | null): string | undefined => {
  if (!type) return undefined;

  return Object.hasOwn(HETEROGENEOUS_TYPE_LABELS, type) ? HETEROGENEOUS_TYPE_LABELS[type] : type;
};
