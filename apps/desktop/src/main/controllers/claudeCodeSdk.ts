import path from 'node:path';

import type { HeterogeneousAgentSessionError } from '@lobechat/electron-client-ipc';
import type { AskUserBridge, AskUserBridgeOptions } from '@lobechat/heterogeneous-agents/askUser';
import { buildHeterogeneousPrompt } from '@lobechat/heterogeneous-agents/protocol';
import {
  buildAgentInput,
  ClaudeAgentSdkSession,
  prepareClaudeCodeLobeHubCli,
  prepareClaudeCodeSystemPrompt,
  type UploadHeterogeneousImage,
} from '@lobechat/heterogeneous-agents/spawn';
import { app as electronApp } from 'electron';

import type { HeteroInflightRunRegistry } from '@/modules/heterogeneousAgent/inflightRunRegistry';
import { describeHeteroCliProcess } from '@/utils/heteroCliProcess';
import { createLogger } from '@/utils/logger';

import type { AgentSession, CliTraceSession, SendPromptParams } from './heterogeneousAgentSession';

const logger = createLogger('controllers:HeterogeneousAgentCtr');

/** Controller-owned services the Claude Code SDK transport runs on. */
export interface ClaudeCodeSdkHost {
  appendCliTraceFile: (
    trace: CliTraceSession | undefined,
    name: string,
    data: string,
  ) => Promise<void> | undefined;
  broadcast: <T>(channel: string, data: T) => void;
  buildSessionSpawnEnv: (session: AgentSession) => NodeJS.ProcessEnv;
  completeCancelledSessionBeforeLaunch: (session: AgentSession) => Promise<void>;
  createCliTraceSession: (args: {
    cliArgs: string[];
    cwd: string;
    imageList: NonNullable<SendPromptParams['imageList']>;
    session: AgentSession;
    stdinPayload: string;
  }) => Promise<CliTraceSession | undefined>;
  /** Attachment cache shared with the other desktop transports. */
  fileCacheDir: string;
  flushCliTrace: (trace: CliTraceSession | undefined) => Promise<void>;
  getInflightRuns: () => HeteroInflightRunRegistry | undefined;
  getSessionErrorPayload: (
    error: unknown,
    session: AgentSession,
  ) => HeterogeneousAgentSessionError | string;
  needsSessionIntroduction: (session: AgentSession) => boolean;
  recordInflightRun: (args: {
    command?: string;
    configDir?: string;
    cwd: string;
    params: SendPromptParams;
    session: AgentSession;
    startedAt: string;
  }) => void;
  resolveSessionCommand: (session: AgentSession) => string;
  setupAcpInterventionForOp: (
    operationId: string,
    sessionId: string,
    provider: NonNullable<AskUserBridgeOptions['provider']>,
  ) => { bridge: AskUserBridge; cleanup: () => Promise<void> };
  /** Uploads an image a tool result carries, instead of streaming its base64. */
  uploadImage: UploadHeterogeneousImage;
  writeCliTraceFile: (
    trace: CliTraceSession | undefined,
    name: string,
    data: string,
  ) => Promise<void> | undefined;
  writeCliTraceJson: (
    trace: CliTraceSession | undefined,
    name: string,
    payload: unknown,
  ) => Promise<void> | undefined;
}

/**
 * The SDK's stream-json user message, and the arguments carrying the `lh`
 * guide and the agent's core instruction out of it. `cleanup` removes the
 * core instruction's file once the turn is over.
 */
const buildClaudeCodeSdkInput = async (
  host: ClaudeCodeSdkHost,
  params: SendPromptParams,
  session: AgentSession,
) => {
  const lobeHubCli = await prepareClaudeCodeLobeHubCli(
    buildHeterogeneousPrompt({
      imageList: params.imageList ?? [],
      isNewSession: host.needsSessionIntroduction(session),
      prompt: params.prompt,
      systemContext: params.systemContext,
    }),
    session.args,
    { resumed: Boolean(session.agentSessionId), version: session.cliVersion },
  );
  const plan = await buildAgentInput('claude-code', lobeHubCli.prompt, {
    cacheDir: host.fileCacheDir,
  });
  const systemPrompt = await prepareClaudeCodeSystemPrompt(params.systemPrompt, session.args, {
    version: session.cliVersion,
  });
  return {
    args: [...lobeHubCli.args, ...(systemPrompt?.args ?? [])],
    cleanup: async () => systemPrompt?.cleanup(),
    stdin: plan.stdin,
  };
};

/**
 * Runs one desktop Claude Code turn through the Agent SDK (the Claude SDK lab).
 *
 * Call stack:
 *
 * HeterogeneousAgentCtr.sendPrompt -> runtimeDispatchers['claude-code']
 *   -> {@link sendPromptWithClaudeCodeSdk}
 */
export async function sendPromptWithClaudeCodeSdk(
  host: ClaudeCodeSdkHost,
  params: SendPromptParams,
  session: AgentSession,
): Promise<void> {
  const cwd = session.cwd || electronApp.getPath('desktop');
  const spawnEnv = host.buildSessionSpawnEnv(session);
  const commandPath = session.resolvedCommandPath ?? host.resolveSessionCommand(session);
  const input = await buildClaudeCodeSdkInput(host, params, session);
  const traceSession = await host.createCliTraceSession({
    cliArgs: ['sdk-stream', ...session.args],
    cwd,
    imageList: params.imageList ?? [],
    session,
    stdinPayload: input.stdin,
  });

  void host.writeCliTraceFile(traceSession, 'stdin.txt', input.stdin);

  if (session.cancelledByUs) {
    await input.cleanup();
    await host.completeCancelledSessionBeforeLaunch(session);
    return;
  }

  // Same floor as the spawned-CLI path: taken before the transport (and the
  // executable it launches) exists.
  const startedAt = new Date().toISOString();
  // Lab permission prompts raise cards on their own bridge (no MCP server).
  const prompts =
    params.permissionMode &&
    host.setupAcpInterventionForOp(params.operationId, session.sessionId, 'claude-code');
  const sdkSession = new ClaudeAgentSdkSession({
    args: [...session.args, ...input.args],
    askUserBridge: prompts ? prompts.bridge : undefined,
    commandPath,
    configDir: spawnEnv.CLAUDE_CONFIG_DIR ?? session.hostedProviderBinding?.profileDir,
    cwd,
    env: spawnEnv,
    onEvents: async (events) => {
      for (const event of events) {
        host.broadcast('heteroAgentEvent', {
          event,
          sessionId: session.sessionId,
        });
      }
    },
    onProcessSpawn: ({ args, command, pid }) => {
      // The SDK launches a real Claude executable, so this run has an orphan
      // to reap after a hard crash exactly like a spawned CLI does. Patched
      // rather than recorded up front: the ledger entry is written before
      // `run()` even starts the transport.
      host.getInflightRuns()?.patch(session.sessionId, {
        ...describeHeteroCliProcess(command, args),
        pid,
      });
    },
    onRawMessage: (line) => host.appendCliTraceFile(traceSession, 'stdout.jsonl', line),
    onRuntimeStatus: (status) => {
      host.broadcast('heteroAgentRuntimeStatus', status);
    },
    onSessionId: (agentSessionId) => {
      if (agentSessionId === session.agentSessionId) return;
      session.agentSessionId = agentSessionId;
      host.getInflightRuns()?.patch(session.sessionId, { agentSessionId });
    },
    onStderr: (data) => host.appendCliTraceFile(traceSession, 'stderr.log', data),
    operationId: params.operationId,
    permissionMode: params.permissionMode,
    // Like the CLI, in every Follow-up mode: a steer is confirmed by its replay.
    replayUserMessages: true,
    resumeSessionId: session.agentSessionId,
    sessionId: session.sessionId,
    stdinPayload: input.stdin,
    uploadImage: host.uploadImage,
  });

  session.sdkSession = sdkSession;
  // The SDK is a Claude Code transport like any other, so a restart mid-run
  // has to find this turn on the ledger. The CLI child it spawns is entered
  // through `onProcessSpawn` once it exists.
  host.recordInflightRun({
    command: path.basename(commandPath),
    configDir: spawnEnv.CLAUDE_CONFIG_DIR ?? session.hostedProviderBinding?.profileDir,
    cwd,
    params,
    session,
    startedAt,
  });

  logger.info('Starting Claude Code SDK session:', {
    commandPath,
    cwd,
    sessionId: session.sessionId,
  });

  try {
    await sdkSession.run();
    session.sdkSession = undefined;
    void host.writeCliTraceJson(traceSession, 'exit.json', {
      finishedAt: new Date().toISOString(),
      transport: 'claude-sdk',
    });
    await host.flushCliTrace(traceSession);
    host.broadcast('heteroAgentSessionComplete', { sessionId: session.sessionId });
  } catch (error) {
    session.sdkSession = undefined;
    logger.error('Claude SDK session error:', error);
    void host.writeCliTraceJson(traceSession, 'process-error.json', {
      message: error instanceof Error ? error.message : String(error),
      name: error instanceof Error ? error.name : 'Error',
      transport: 'claude-sdk',
    });
    await host.flushCliTrace(traceSession);

    if (session.cancelledByUs) {
      host.broadcast('heteroAgentSessionComplete', { sessionId: session.sessionId });
      return;
    }

    const sessionError = host.getSessionErrorPayload(error, session);
    host.broadcast('heteroAgentSessionError', {
      error: sessionError,
      sessionId: session.sessionId,
    });
    throw new Error(typeof sessionError === 'string' ? sessionError : sessionError.message, {
      cause: error,
    });
  } finally {
    // Cancels a card still waiting: the run that asked is gone.
    if (prompts) await prompts.cleanup();
    await input.cleanup();
    await session.hostedProviderBinding?.cleanup();
  }
}
