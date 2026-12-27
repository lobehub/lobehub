/**
 * Agent env keys that already choose which login (or credential) Codex uses:
 * its own home (another `auth.json`) or an API key. With any of these set, a
 * subscription account pool could only be overridden by the agent.
 */
export const CODEX_AGENT_LOGIN_ENV_KEYS = [
  'CODEX_HOME',
  'CODEX_API_KEY',
  'OPENAI_API_KEY',
] as const;

/** Whether the agent's own env decides the Codex login, so account routing must stay out. */
export const codexAgentEnvPicksLogin = (
  agentEnv: Record<string, string | undefined> | undefined,
): boolean => CODEX_AGENT_LOGIN_ENV_KEYS.some((key) => agentEnv?.[key]?.trim());
