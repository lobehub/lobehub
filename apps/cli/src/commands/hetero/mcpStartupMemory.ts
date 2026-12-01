import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  hasClaudeAiConnectors,
  type SpawnAgentMcpStartupWait,
} from '@lobechat/heterogeneous-agents/spawn';

import { resolveCliDirName } from '../../constants/identity';

/**
 * What the last Claude Code run on this device saw while its first message
 * waited for MCP servers, keyed by Claude Code config directory (one per
 * signed-in account) and project directory: a project's settings can turn
 * claude.ai connectors off, which `mcp_status` cannot tell apart from an
 * account that has none.
 *
 * claude.ai connectors show up in `mcp_status` only after Claude Code fetched
 * their list (see `MCP_STARTUP_DISCOVERY_MS`). Remembering that an account has
 * them lets the next run wait exactly until they appear, and an account
 * without them skip the discovery wait.
 */
interface McpStartupMemoryFile {
  [scope: string]: { claudeAiConnectors: boolean; updatedAt: number };
}

const memoryFile = () =>
  path.join(os.homedir(), resolveCliDirName(), 'claude-code-mcp-startup.json');

/** Where a run's connector setup comes from: its Claude Code config and project. */
export interface McpStartupScope {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

const scopeKey = ({ cwd, env }: McpStartupScope) =>
  `${env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : 'default'}\n${path.resolve(cwd)}`;

const readMemory = async (): Promise<McpStartupMemoryFile> => {
  try {
    const parsed = JSON.parse(await readFile(memoryFile(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

/**
 * A remembered "no connectors" lets runs skip the discovery wait, so a
 * connector added later would only be noticed by luck. Forget it after a day.
 */
const NO_CONNECTORS_TTL_MS = 24 * 60 * 60 * 1000;

/** Whether the last run in this scope saw claude.ai connectors; undefined when unknown. */
export const loadExpectClaudeAiConnectors = async (
  scope: McpStartupScope,
  now = Date.now(),
): Promise<boolean | undefined> => {
  const entry = (await readMemory())[scopeKey(scope)];
  if (typeof entry?.claudeAiConnectors !== 'boolean') return;
  if (!entry.claudeAiConnectors && !(now - entry.updatedAt < NO_CONNECTORS_TTL_MS)) return;
  return entry.claudeAiConnectors;
};

/**
 * Best effort: a lost write only costs the next run the discovery wait.
 *
 * @param claudeAiConnectors undefined forgets what was known, for a wait that
 *   ended before the connector list could have arrived
 */
export const saveClaudeAiConnectorsSeen = async (
  claudeAiConnectors: boolean | undefined,
  scope: McpStartupScope,
): Promise<void> => {
  try {
    const memory = await readMemory();
    const key = scopeKey(scope);
    // Rewrite even an unchanged value: it renews the "no connectors" expiry.
    if (claudeAiConnectors === undefined) delete memory[key];
    else memory[key] = { claudeAiConnectors, updatedAt: Date.now() };
    const file = memoryFile();
    await mkdir(path.dirname(file), { recursive: true });
    // Concurrent runs each rename a complete file; the last one wins.
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(memory, null, 2));
    await rename(temp, file);
  } catch {
    // Not worth failing a run over.
  }
};

/** The `mcpStartupWait` of a conversation run: primed from, and teaching, this device's memory. */
export const resolveMcpStartupWait = async (
  scope: McpStartupScope,
): Promise<SpawnAgentMcpStartupWait> => {
  const expectClaudeAiConnectors = await loadExpectClaudeAiConnectors(scope);
  return {
    expectClaudeAiConnectors,
    onSettled: ({ outcome, servers }) => {
      const seen = hasClaudeAiConnectors(servers);
      if (seen) return void saveClaudeAiConnectorsSeen(true, scope);
      // Only a full discovery wait proves there are none: a wait cut short saw
      // part of the list, and a run that already expected none settled on the
      // first answer, so renewing from it would keep a stale "none" forever.
      if (outcome === 'settled' && expectClaudeAiConnectors !== false)
        void saveClaudeAiConnectorsSeen(false, scope);
      // Expected connectors never showed up (removed, or signed out): forget
      // them so the next run does not wait out the time limit again.
      else if (outcome === 'timeout' && expectClaudeAiConnectors)
        void saveClaudeAiConnectorsSeen(undefined, scope);
    },
  };
};
