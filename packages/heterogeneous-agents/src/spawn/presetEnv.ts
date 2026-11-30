import { buildClaudeCodeEntrypointEnv, CLAUDE_CODE_ENTRYPOINT_ENV } from '../claudeCodeEntrypoint';
import { getAntigravitySpawnEnv } from './antigravity';

/**
 * Environment variables a host always sets for a heterogeneous agent, shared by
 * every spawn site (desktop CLI/SDK runs, `lh hetero exec`). Hosts apply them
 * over the inherited environment and under the agent's configured `env`, so an
 * explicit per-agent setting still wins.
 */
const HETEROGENEOUS_AGENT_PRESET_ENV: Partial<Record<string, Readonly<Record<string, string>>>> = {
  /**
   * Headless Claude Code (`-p`, also the Agent SDK) starts the first model call
   * without waiting for MCP servers, and claude.ai connectors (Microsoft 365,
   * Gmail, ...) connect last because their list is fetched from claude.ai first.
   * Our runs send the prompt at spawn and usually exit after one turn, so those
   * tools never reach the model. Waiting costs about 1.5s per turn and is
   * capped by `MCP_CONNECT_TIMEOUT_MS` (5s by default) when a server hangs.
   */
  'claude-code': { MCP_CONNECTION_NONBLOCKING: 'false' },
  /** A one-shot print-mode process cannot reliably service background tasks. */
  'codebuddy': { CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS: '1' },
};

/**
 * The environment a host spawns a run with: what it inherited, then the
 * presets, then the agent's own `env` on top. For Claude Code,
 * use the agent's launch source choice, or the one forwarded by a wrapper.
 * Claude Code receives either the fixed LobeHub entrypoint or its own default.
 */
export const getHeterogeneousAgentSpawnEnv = <T extends Record<string, string | undefined>>(
  agentType: string,
  agentEnv?: Readonly<Record<string, string>>,
  inheritedEnv?: T,
): T => {
  const entrypointEnv =
    agentType === 'claude-code'
      ? buildClaudeCodeEntrypointEnv(
          agentEnv?.[CLAUDE_CODE_ENTRYPOINT_ENV] ?? inheritedEnv?.[CLAUDE_CODE_ENTRYPOINT_ENV],
        )
      : {};
  const env: Record<string, string | undefined> = {
    ...inheritedEnv,
    ...HETEROGENEOUS_AGENT_PRESET_ENV[agentType],
    ...entrypointEnv,
    ...agentEnv,
  };
  if (agentType === 'claude-code') {
    const entrypoint = entrypointEnv[CLAUDE_CODE_ENTRYPOINT_ENV];
    if (entrypoint) env[CLAUDE_CODE_ENTRYPOINT_ENV] = entrypoint;
    else delete env[CLAUDE_CODE_ENTRYPOINT_ENV];
  }
  return agentType === 'antigravity' ? getAntigravitySpawnEnv(env as T) : (env as T);
};
