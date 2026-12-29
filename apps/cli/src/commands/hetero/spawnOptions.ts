import { usesHeterogeneousSessionInitialModel } from '@lobechat/heterogeneous-agents';
import type { AskUserBridge } from '@lobechat/heterogeneous-agents/askUser';
import { HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV } from '@lobechat/heterogeneous-agents/protocol';
import { resolveHeteroSpawnCommand } from '@lobechat/heterogeneous-agents/resolveCliCommand';
import type { spawnAgent, UploadHeterogeneousImage } from '@lobechat/heterogeneous-agents/spawn';

import { buildAgentProcessEnv } from './agentProcessEnv';
import { buildExtraArgs, type HeteroCliArgumentOptions } from './buildExtraArgs';
import { callerToolSpawnArgs, callerToolSpawnEnv, resolveBrainScratchCwd } from './callerTools';
import { dispatchedModeSpawnOptions } from './dispatchedModes';
import { resolveMcpStartupWait } from './mcpStartupMemory';
import type { ResolvedPrompt } from './prompt';

export type HeteroSpawnOptions = Omit<Parameters<typeof spawnAgent>[0], 'prompt'>;

export type ResolvedSpawnCommand = Awaited<ReturnType<typeof resolveHeteroSpawnCommand>>;

export interface HeteroSpawnInputs {
  askBridge?: AskUserBridge;
  askMcpConfigPath?: string;
  /** Whether the run answers a LobeHub conversation (server-ingest mode). */
  conversation: boolean;
  /** Run identity for the agent's env: echoed ids, or a prewarmed run's context files. */
  identityEnv?: Record<string, string>;
  /** Run settings the dispatch carried (Claude Code modes/tools/instruction, Codex Plan switch). */
  modes: Pick<
    ResolvedPrompt,
    | 'brainExec'
    | 'builtinTools'
    | 'callerTools'
    | 'collaborationMode'
    | 'denyToolPermissions'
    | 'handTools'
    | 'permissionMode'
    | 'runtimePrompt'
    | 'systemPrompt'
  >;
  operationId: string;
  options: HeteroCliArgumentOptions & { command?: string; cwd?: string };
  /** Reuse a binary resolved earlier (a prewarmed run did so before its claim). */
  resolvedCommand?: ResolvedSpawnCommand;
  /** Conversation id, used to isolate Brain-Hand scratch cwds per topic. */
  topicId?: string;
  uploadImage?: UploadHeterogeneousImage;
}

/**
 * The `spawnAgent` options of one `lh hetero exec` run. A cold run and a
 * prewarmed one build them here alike, so a prewarmed agent is started exactly
 * as a cold spawn would start it.
 */
export const buildHeteroSpawnOptions = async ({
  askBridge,
  askMcpConfigPath,
  conversation,
  identityEnv,
  modes,
  operationId,
  options,
  resolvedCommand: knownCommand,
  topicId,
  uploadImage,
}: HeteroSpawnInputs): Promise<{
  resolvedCommand: ResolvedSpawnCommand;
  spawnOptions: HeteroSpawnOptions;
}> => {
  const extraArgs = [
    ...(buildExtraArgs(options) ?? []),
    // Point the supported CLI at the lobe_cc AskUserQuestion MCP server we just mounted.
    ...(askMcpConfigPath ? ['--mcp-config', askMcpConfigPath] : []),
    ...callerToolSpawnArgs(options.type, modes),
  ];
  // Resolve the CLI binary once, up front, and reuse it for both the initial
  // run and the resume-retry. For each provider's default bare command
  // this finds the validated binary — including an app-bundled Codex CLI when
  // a broken `codex` shim shadows PATH — so sandbox/terminal runs no longer
  // ENOENT on a stale global install. Custom commands are used verbatim.
  const resolvedCommand =
    knownCommand ?? (await resolveHeteroSpawnCommand(options.type, options.command));
  const processEnv = {
    ...buildAgentProcessEnv({ pathEnv: resolvedCommand.pathEnv }),
    ...identityEnv,
  };
  const toolEnv = callerToolSpawnEnv(options.type, modes);
  const commandEnv = Object.keys(toolEnv).length > 0 ? { ...processEnv, ...toolEnv } : processEnv;
  const env = Object.keys(commandEnv).length > 0 ? commandEnv : undefined;
  const cwd =
    modes.handTools || modes.brainExec
      ? resolveBrainScratchCwd(topicId)
      : options.cwd || process.cwd();
  const spawnOptions: HeteroSpawnOptions = {
    agentType: options.type,
    askUserBridge: askBridge,
    command: resolvedCommand.command,
    commandVersion: resolvedCommand.version,
    conversation,
    cwd,
    detached: process.env[HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV] !== '1',
    env,
    extraArgs,
    // Device and sandbox executions are observed through the same gateway stream as native
    // server agents. Ask Claude Code for content-block deltas so the current conversation
    // receives text while the process is running, not only the terminal assistant snapshot.
    includePartialMessages: options.type === 'claude-code',
    initialModel: usesHeterogeneousSessionInitialModel(options.type) ? options.model : undefined,
    // Keep Claude Code's stdin open while it can still use input: closing it
    // early makes print mode kill background tasks after 10 minutes.
    liveInput: options.type === 'claude-code',
    // A conversation run waits for MCP servers itself: the chat shows progress and a skip.
    mcpStartupWait:
      options.type === 'claude-code' && conversation
        ? await resolveMcpStartupWait({ cwd, env: { ...process.env, ...env } })
        : undefined,
    operationId,
    // Claude Code permission mode, Codex Plan switch.
    ...dispatchedModeSpawnOptions(options.type, modes),
    uploadImage,
  };
  return { resolvedCommand, spawnOptions };
};
