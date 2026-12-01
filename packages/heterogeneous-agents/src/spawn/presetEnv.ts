import { getAntigravitySpawnEnv } from '../adapters/antigravity/launch';
import {
  buildClaudeCodeEntrypointEnv,
  CLAUDE_CODE_ENTRYPOINT_ENV,
} from '../adapters/claudeCode/entrypoint';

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
   *
   * `CLAUDE_CODE_MCP_STARTUP_WAIT_MS=0` keeps that cap. Once `--mcp-config`
   * names a server (the `lobe_cc` server LobeHub mounts), Claude Code holds the
   * first turn again for every server still connecting, up to `MCP_TIMEOUT`
   * (30s; measured on 2.1.332), so a single server slower than 5s delayed every
   * turn by up to 30s. A server past the cap keeps connecting in the background
   * and its tools join later calls of the turn. `lobe_cc` is `alwaysLoad`, so
   * the connect wait above still covers it; that wait exists only because of
   * `MCP_CONNECTION_NONBLOCKING=false`, and without it AskUserQuestion can be
   * missing from the first call. Builds predating the variable (2.1.274) ignore
   * it. https://code.claude.com/docs/en/env-vars
   *
   * A live run with `mcpStartupWait` (`lh hetero exec`) turns the variable
   * back to `true` and waits itself, so it can show which server it waits for
   * and let the user skip; see `waitForClaudeCodeMcpStartup`.
   */
  'claude-code': { CLAUDE_CODE_MCP_STARTUP_WAIT_MS: '0', MCP_CONNECTION_NONBLOCKING: 'false' },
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
