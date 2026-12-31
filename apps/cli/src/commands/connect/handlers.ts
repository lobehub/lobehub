import { type DeviceControlDeps, executeDeviceRpc } from '@lobechat/device-control';
import { BROWSER_IDENTIFIER } from '@lobechat/device-control/agent-browser';
import { COMPUTER_USE_IDENTIFIER } from '@lobechat/device-control/computer-use';
import {
  redeemManagedHandExecEnv,
  redeemManagedRunCredentials,
  redeemOwnHandExecEnv,
  redeemOwnRunCredentials,
} from '@lobechat/device-control/run-credentials';
import type {
  AgentRunRequestMessage,
  ExecSessionOpenMessage,
  GatewayClient,
  RpcRequestMessage,
  SystemInfoRequestMessage,
  ToolCallRequestMessage,
} from '@lobechat/device-gateway-client';
import { watchConnectionLoss } from '@lobechat/device-gateway-client';
import type { RuntimeProbeCache } from '@lobechat/heterogeneous-agents/runtimeProbeCache';
import { executeDeviceOperation } from '@lobechat/local-file-shell/shell';
import { VISITOR_FENCE_TOOL_API, type VisitorFencedToolArguments } from '@lobechat/types';

import { cliFetch } from '../../api/fetch';
import type { resolveToken } from '../../auth/resolveToken';
import type { CliMaintenance } from '../../daemon/maintenance';
import { appendLog } from '../../daemon/manager';
import type { WorkQueue } from '../../daemon/workQueue';
import type { ActivityReporter } from '../../device/activityHook';
import { spawnHeteroAgentRun } from '../../device/agentRun';
import { handleExecSessionOpen } from '../../device/execRelay';
import { runDeviceMcp } from '../../device/goMcp';
import { executeDeviceMcpCall } from '../../device/mcp';
import { collectSystemInfo } from '../../device/systemInfo';
import { visitorFences } from '../../device/visitorFence';
import { executeToolCall } from '../../tools';
import { executeBrowserCall, type resolveBrowserDevice } from '../../tools/browser';
import { executeComputerUseCall, type resolveComputerUseDevice } from '../../tools/computerUse';
import { createImageUploader } from '../../tools/imageUploader';
import { log } from '../../utils/logger';
import { prepareCompletionReply } from './completionWatch';

/** Everything a gateway connection's request handlers need from the host process. */
export interface GatewayHandlerContext {
  /** Present when `LOBEHUB_DEVICE_ACTIVITY_COMMAND` reports this device's work. */
  activity?: ActivityReporter;
  /**
   * Hidden coding-plan Brain node lockdown (`LOBEHUB_BRAIN_ONLY=1`): refuses
   * `exec_session_open` (`lh device exec`), interactive terminals, tunnels, file
   * browsing, and non-hand-proxy agent runs. Only locked-down Brain-Hand Claude
   * Code runs, cancellation (`cancelHeteroTask`), CLI maintenance, and credential
   * RPCs are permitted.
   */
  brainOnly?: boolean;
  /** Present when an `agent-browser` binary enabled the browser tool on this device. */
  browser?: Awaited<ReturnType<typeof resolveBrowserDevice>>;
  /** Present when `--auv` enabled Computer Use on this device. */
  computerUse?: Awaited<ReturnType<typeof resolveComputerUseDevice>>;
  deps: DeviceControlDeps;
  error: (msg: string) => void;
  /**
   * Set by `lh connect external`: this connection only serves the external agents registered on
   * this machine. Every other remote operation — tool calls, file / git RPCs, agent runs, exec
   * relays — is refused, so connecting an agent never opens the machine to LobeHub at large.
   */
  externalOnly?: boolean;
  /** Read at dispatch time — the underlying auth may be refreshed mid-session. */
  getAuth: () => Awaited<ReturnType<typeof resolveToken>>;
  /** Credentials tools may use against the server API (e.g. image upload); none when absent. */
  getToolAuth: () => Awaited<ReturnType<typeof resolveToken>> | undefined;
  info: (msg: string) => void;
  isDaemonChild: boolean;
  maintenance: CliMaintenance;
  /** Process-wide native runtime probe, shared by every gateway connection. */
  nativeRuntimes: RuntimeProbeCache;
  recordRequest: () => void;
  /** Everything this process runs goes through here, so a CLI update never cuts it. */
  work: WorkQueue;
}

/**
 * Bind the request handlers shared by every gateway connection this process
 * owns — the personal connection and any workspace-share connections opened via
 * the `enrollWorkspace` RPC — so a workspace principal exposes exactly the same
 * tool / RPC / agent-run surface as the personal one.
 */
/** The device tools an external-agent-only connection serves: run, stop and describe them. */
export const EXTERNAL_AGENT_TOOL_APIS: ReadonlySet<string> = new Set([
  'cancelHeteroTask',
  'checkPlatformCapability',
  'getAgentProfile',
  'runHeteroTask',
  'scanHeterogeneousAgents',
]);

/** CLI self-maintenance stays available, so the connection can still be updated remotely. */
const MAINTENANCE_RPC_METHODS: ReadonlySet<string> = new Set([
  'checkCliUpdate',
  'getCliUpdateState',
  'restartCli',
]);

/** RPCs permitted on a hidden Brain-only node (maintenance + server-managed credential/quota). */
const BRAIN_ONLY_RPC_METHODS: ReadonlySet<string> = new Set([
  ...MAINTENANCE_RPC_METHODS,
  'checkAgentCredential',
  'getClaudeCodeQuota',
  'installAgentCredential',
  'removeAgentCredential',
]);

const BRAIN_ONLY_TOOL_APIS: ReadonlySet<string> = new Set(['cancelHeteroTask']);

const BRAIN_ONLY_REFUSAL =
  'This node is a platform-managed coding-plan Brain; direct terminal, file, exec, and unlocked agent operations are disabled.';

const BRAIN_ONLY_RAW_OAUTH_REFUSAL =
  'This Brain node refuses raw OAuth credentials when local tools are enabled; dispatch with a local-proxy or relay credential instead.';

/**
 * Policy gate for `agent_run_request` on a `LOBEHUB_BRAIN_ONLY=1` node:
 * - Legacy MCP hand-proxy mode (`handTools` set): Claude Code only (native tools stripped).
 * - Converged `lh device exec` Brain-Hand mode (`brainExec` set): any local CLI provider,
 *   but defense-in-depth refuses raw `claude-oauth-token` credentials because the CLI retains
 *   Bash (only `claude-oauth-local-proxy`, intercepted by `lh connect` in memory over loopback,
 *   or short-lived `anthropic-relay` tokens are allowed).
 */
const checkBrainOnlyAgentRun = (
  request: AgentRunRequestMessage,
): { allowed: true } | { allowed: false; reason: string } => {
  if (request.brainExec) {
    if (
      request.runCredential?.provider === 'claude-code' &&
      request.runCredential.secret.type === 'claude-oauth-token'
    ) {
      return { allowed: false, reason: BRAIN_ONLY_RAW_OAUTH_REFUSAL };
    }
    return { allowed: true };
  }
  if (request.agentType === 'claude-code' && request.handTools) {
    return { allowed: true };
  }
  return { allowed: false, reason: BRAIN_ONLY_REFUSAL };
};

/**
 * How long after its last tool call a conversation may still count on what this process keeps for
 * it: MCP sessions with their state, output of finished commands, operation scopes. As long as
 * the device's MCP runtime keeps an idle session.
 */
const TOOL_SESSION_IDLE_MS = 30 * 60 * 1000;

/**
 * A share visitor's call: the plain call it carries, and the only way to run it.
 * An envelope that cannot be read is still a fenced call, and fails as one.
 */
const readFencedToolCall = (request: ToolCallRequestMessage) => {
  const { toolCall } = request;
  if (toolCall.apiName !== VISITOR_FENCE_TOOL_API) return;
  let envelope: Partial<VisitorFencedToolArguments> = {};
  try {
    envelope = JSON.parse(toolCall.arguments);
  } catch {
    // Left empty: the fence refuses a call that names no visitor.
  }
  const { fence } = envelope;
  return {
    execute: (apiName: string, argumentsJson: string, timeout?: number) =>
      visitorFences.executeTool(
        JSON.stringify({ apiName, arguments: argumentsJson, fence }),
        timeout,
      ),
    request: {
      ...request,
      toolCall: {
        ...toolCall,
        apiName: envelope.apiName ?? toolCall.apiName,
        arguments: envelope.arguments ?? '{}',
      },
    },
  };
};

const EXTERNAL_ONLY_REFUSAL =
  'This device is connected for external agents only (lh connect external); it does not run other remote operations.';

export function bindGatewayClientHandlers(
  client: GatewayClient,
  ctx: GatewayHandlerContext,
  connectionWorkspaceId?: string,
) {
  const {
    activity,
    brainOnly,
    browser,
    computerUse,
    deps,
    error,
    externalOnly,
    getAuth,
    getToolAuth,
    info,
    isDaemonChild,
    maintenance,
    recordRequest,
    work,
  } = ctx;

  // The MCP calls that this connection runs by ticket, by the request ID it got.
  const activeMcp = new Map<string, AbortController>();
  // Redeeming a ticket takes an account login, and a Brain-only node runs no MCP server.
  const toolAuth = getToolAuth();
  const takesMcpTickets =
    !externalOnly && !brainOnly && !!toolAuth && toolAuth.tokenType !== 'serviceToken';
  if (takesMcpTickets)
    client.on('tool_call_cancel', ({ requestId }) => activeMcp.get(requestId)?.abort());
  // `mcpV1` and `toolCallCancelV1` are left out: no server hands out tickets yet, and their
  // format may still change. Declaring them would hold a released client to it.
  if (!externalOnly) client.setCapabilities({ terminalRpc: true });

  const runMcpByTicket = async (request: ToolCallRequestMessage) => {
    const { requestId } = request;
    const deviceId = client.currentDeviceId;
    if (!deviceId) throw new Error('Unsupported device.');
    if (!requestId || activeMcp.has(requestId)) return;
    const stop = new AbortController();
    activeMcp.set(requestId, stop);
    const connection = watchConnectionLoss(client);
    try {
      await work.run('request', () =>
        runDeviceMcp(request, {
          cancel: stop.signal,
          client,
          deviceId,
          getAuth: getToolAuth,
          signal: connection.signal,
          workspaceId: connectionWorkspaceId,
        }),
      );
    } finally {
      activeMcp.delete(requestId);
      connection.dispose();
    }
  };

  // Handle system info requests
  client.on('system_info_request', async (request: SystemInfoRequestMessage) => {
    info(`Received system_info_request: requestId=${request.requestId}`);
    const systemInfo = await collectSystemInfo(ctx.nativeRuntimes, computerUse, browser);
    client.sendSystemInfoResponse({
      requestId: request.requestId,
      result: { success: true, systemInfo },
    });
  });

  // Handle tool call requests
  client.on('tool_call_request', async (received: ToolCallRequestMessage) => {
    recordRequest();
    const endActivity = activity?.begin();
    const fenced = readFencedToolCall(received);
    // What the call is, for the log and the completion watch; `fenced` decides where it runs.
    const request = fenced?.request ?? received;
    const { operationId, requestId, timeout, toolCall } = request;
    // An MCP server runs on the machine itself, so no fenced call goes this way.
    if (takesMcpTickets && !fenced && toolCall.identifier === 'lobe-device-mcp') {
      try {
        await runMcpByTicket(request);
      } catch {
        // The ticket, the arguments and the output of the call stay out of the log.
        error('An MCP call was not confirmed.');
      } finally {
        endActivity?.();
      }
      return;
    }
    if (isDaemonChild) {
      appendLog(
        `[TOOL] ${toolCall.apiName}${operationId ? ` op=${operationId}` : ''} (${requestId})`,
      );
    } else {
      log.toolCall(toolCall.apiName, requestId, toolCall.arguments, operationId);
    }

    // Timed on the DEVICE's clock. The server can only see the whole dispatch
    // round trip, so reporting this back is what separates a slow tool from
    // slow transport.
    const startedAt = performance.now();
    const dispatch = async () => {
      const type = toolCall.type ?? 'tool';
      if (brainOnly && (type !== 'tool' || !BRAIN_ONLY_TOOL_APIS.has(toolCall.apiName))) {
        return {
          content: BRAIN_ONLY_REFUSAL,
          error: BRAIN_ONLY_REFUSAL,
          state: undefined,
          success: false,
        };
      }
      if (
        externalOnly &&
        (type !== 'tool' ||
          toolCall.identifier === COMPUTER_USE_IDENTIFIER ||
          toolCall.identifier === BROWSER_IDENTIFIER ||
          !EXTERNAL_AGENT_TOOL_APIS.has(toolCall.apiName))
      ) {
        return {
          content: EXTERNAL_ONLY_REFUSAL,
          error: EXTERNAL_ONLY_REFUSAL,
          state: undefined,
          success: false,
        };
      }
      if (fenced) return fenced.execute(toolCall.apiName, toolCall.arguments, timeout);
      // Route on the explicit discriminator, never on the apiName alone: a
      // call of a kind this client does not run (e.g. an MCP server's
      // `runCommand`) must fail instead of reaching a same-named local tool.
      if (type === 'mcp') {
        // A tunneled MCP call for a server only this machine reaches: a stdio
        // binary, or a localhost / LAN HTTP endpoint.
        if (!toolCall.params) {
          const message = 'MCP tool call is missing its connection params.';
          return { content: message, error: message, state: undefined, success: false };
        }
        // The result goes back on this connection: once it is lost, questions
        // the call is still waiting on end with `cancel`
        const connection = watchConnectionLoss(client);
        try {
          return await executeDeviceMcpCall(
            {
              apiName: toolCall.apiName,
              arguments: toolCall.arguments,
              cancelOn: connection.signal,
              params: toolCall.params,
              timeout,
            },
            getToolAuth,
          );
        } finally {
          connection.dispose();
        }
      }
      if (type !== 'tool') {
        const message = `This device's lh connect does not support "${type}" tool calls. Update the LobeHub CLI and retry.`;
        return { content: message, error: message, state: undefined, success: false };
      }
      // Computer Use's `runCommand` shares its apiName with the shell tool, and
      // the browser's apis (`click`, `screenshot`, …) are routed by identifier too.
      return toolCall.identifier === COMPUTER_USE_IDENTIFIER
        ? executeComputerUseCall(
            computerUse,
            toolCall.apiName,
            toolCall.arguments,
            timeout,
            createImageUploader(getToolAuth()),
          )
        : toolCall.identifier === BROWSER_IDENTIFIER
          ? executeBrowserCall(browser, toolCall.apiName, toolCall.arguments, timeout)
          : executeToolCall(toolCall.apiName, toolCall.arguments, timeout, getToolAuth());
    };
    const result = await executeDeviceOperation({ apiName: toolCall.apiName, operationId }, () =>
      work.run('request', dispatch),
    ).catch((err: Error) => ({
      content: '',
      error: err.message,
      state: undefined,
      success: false,
    }));
    work.keepFor('tool session', TOOL_SESSION_IDLE_MS);
    endActivity?.();
    const executionTimeMs = Math.round(performance.now() - startedAt);

    if (isDaemonChild) {
      appendLog(
        `[RESULT] ${result.success ? 'OK' : 'FAIL'} ${executionTimeMs}ms${operationId ? ` op=${operationId}` : ''} (${requestId})`,
      );
    } else {
      log.toolResult(requestId, result.success, result.content, operationId);
    }

    const reply = prepareCompletionReply(
      request,
      {
        content: result.content,
        error: result.error,
        executionTimeMs,
        state: result.state,
        success: result.success,
      },
      {
        executeTool: fenced?.execute,
        getReporter: () => client,
        getToolAuth,
        hold: () => work.hold('completion report'),
        logger: {
          error: (...args) => error(args.join(' ')),
          info: (...args) =>
            isDaemonChild ? appendLog(`[COMPLETION] ${args.join(' ')}`) : info(args.join(' ')),
          warn: (...args) => error(args.join(' ')),
        },
      },
    );
    client.sendToolCallResponse({ requestId, result: reply });
  });

  // Handle generic server-internal device RPCs (git / workspace / file ops).
  // Shares the `@lobechat/device-control` dispatcher with the desktop app so the
  // CLI exposes the same remote-device control surface.
  client.on('rpc_request', async (request: RpcRequestMessage) => {
    const { method, params, requestId } = request;
    if (isDaemonChild) appendLog(`[RPC] ${method} (${requestId})`);
    else info(`Received rpc_request: method=${method} (${requestId})`);

    if (brainOnly && !BRAIN_ONLY_RPC_METHODS.has(method)) {
      client.sendRpcResponse({
        requestId,
        result: { error: BRAIN_ONLY_REFUSAL, success: false },
      });
      return;
    }

    if (externalOnly && !MAINTENANCE_RPC_METHODS.has(method)) {
      client.sendRpcResponse({
        requestId,
        result: { error: EXTERNAL_ONLY_REFUSAL, success: false },
      });
      return;
    }

    const endActivity = activity?.begin();
    try {
      const run = () => executeDeviceRpc(method, params, deps);
      const isMaintenance = ['getCliUpdateState', 'checkCliUpdate', 'restartCli'].includes(method);
      const data = await (isMaintenance ? run() : work.run('request', run));
      client.sendRpcResponse({ requestId, result: { data, success: true } });
      if (method === 'restartCli') maintenance.afterResponse();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isDaemonChild) appendLog(`[RPC ERROR] ${method}: ${message} (${requestId})`);
      else error(`rpc_request method=${method} failed: ${message}`);
      client.sendRpcResponse({ requestId, result: { error: message, success: false } });
    } finally {
      endActivity?.();
    }
  });

  // Handle gateway-dispatched agent runs (heterogeneous agents, e.g. Claude
  // Code). Mirrors the desktop app: spawn `lh hetero exec`, which owns the full
  // execution + server-ingest pipeline. Ack with the spawn outcome — `accepted`
  // once the child starts, `rejected` if it fails to spawn (e.g. bad cwd) — so
  // a failed dispatch surfaces as an error instead of a stuck assistant message.
  client.on('agent_run_request', async (request: AgentRunRequestMessage) => {
    recordRequest();
    // Covers the dispatch; the run itself is polled through the task registry.
    const endActivity = activity?.begin();
    info(
      `Received agent_run_request: operationId=${request.operationId} type=${request.agentType}`,
    );
    if (externalOnly) {
      client.sendAgentRunAck({
        operationId: request.operationId,
        reason: EXTERNAL_ONLY_REFUSAL,
        status: 'rejected',
      });
      endActivity?.();
      return;
    }
    if (brainOnly) {
      const check = checkBrainOnlyAgentRun(request);
      if (!check.allowed) {
        client.sendAgentRunAck({
          operationId: request.operationId,
          reason: check.reason,
          status: 'rejected',
        });
        endActivity?.();
        return;
      }
    }
    try {
      const { serverUrl, token } = getAuth();
      // A managed computer has no login of a person's own; anywhere else the server takes that one.
      const ownLogin = getToolAuth();
      const ack = await work.run('request', async () => {
        const ticket = request.credentialTicket;
        const redeem = ownLogin ? redeemOwnRunCredentials : redeemManagedRunCredentials;
        const credentials =
          ticket && ownLogin?.tokenType !== 'apiKey'
            ? await redeem({ fetch: cliFetch, serverUrl, ticket, token })
            : undefined;
        return spawnHeteroAgentRun(
          {
            agentEnv: request.agentEnv,
            agentId: request.agentId,
            agentType: request.agentType,
            assistantMessageId: request.assistantMessageId,
            args: request.args,
            brainExec: request.brainExec,
            builtinTools: request.builtinTools,
            callerTools: request.callerTools,
            claudeAccountRouting: request.claudeAccountRouting,
            claudeCodeEntrypoint: request.claudeCodeEntrypoint,
            codexAccountRouting: request.codexAccountRouting,
            collaborationMode: request.collaborationMode,
            credentials,
            cwd: request.cwd,
            denyToolPermissions: request.denyToolPermissions,
            deviceId: client.currentDeviceId,
            ...(ownLogin ? {} : { getManagedAuthToken: () => getAuth().token }),
            handTools: request.handTools,
            imageList: request.imageList,
            jwt: request.jwt,
            operationId: request.operationId,
            permissionMode: request.permissionMode,
            prompt: request.prompt,
            resumeFallbackSystemContext: request.resumeFallbackSystemContext,
            resumeSessionId: request.resumeSessionId,
            runCredential: request.runCredential,
            runtimePrompt: request.runtimePrompt,
            serverUrl,
            systemContext: request.systemContext,
            systemPrompt: request.systemPrompt,
            topicId: request.topicId,
            workspaceId: request.ingestWorkspaceId ?? request.workspaceId ?? connectionWorkspaceId,
          },
          { error, info },
        );
      });
      client.sendAgentRunAck({ operationId: request.operationId, ...ack });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      error(`agent_run_request failed: ${reason}`);
      client.sendAgentRunAck({ operationId: request.operationId, reason, status: 'rejected' });
    } finally {
      endActivity?.();
    }
  });

  // Handle incoming per-session exec relay requests (from `lh device exec` or
  // a remote orchestrator). Opens a dedicated binary WebSocket to the relay
  // and serves one RBEP session on it.
  client.on('exec_session_open', async (request: ExecSessionOpenMessage) => {
    recordRequest();
    // No relay socket is opened, so the requester sees the session never come up.
    if (brainOnly) {
      error(`Refused exec_session_open: ${BRAIN_ONLY_REFUSAL}`);
      return;
    }
    if (externalOnly) {
      error(`Refused exec_session_open: ${EXTERNAL_ONLY_REFUSAL}`);
      return;
    }
    const endActivity = activity?.begin();
    try {
      await work.run('exec session', () =>
        handleExecSessionOpen(
          client.getGatewayUrl(),
          request,
          { error, info },
          {
            redeemRunEnv: async (ticket) => {
              const { serverUrl, token } = getAuth();
              const ownLogin = getToolAuth();
              if (ownLogin?.tokenType === 'apiKey') return undefined;
              const redeem = ownLogin ? redeemOwnHandExecEnv : redeemManagedHandExecEnv;
              return redeem({ fetch: cliFetch, serverUrl, ticket, token });
            },
          },
        ),
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      error(`exec_session_open failed: ${reason}`);
    } finally {
      endActivity?.();
    }
  });
}
