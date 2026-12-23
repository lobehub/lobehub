import { type DeviceControlDeps, executeDeviceRpc } from '@lobechat/device-control';
import { BROWSER_IDENTIFIER } from '@lobechat/device-control/agent-browser';
import { COMPUTER_USE_IDENTIFIER } from '@lobechat/device-control/computer-use';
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
import {
  assertFileGrant,
  getFileVersion,
  isDeviceFileWrite,
} from '@lobechat/local-file-shell/file';
import { executeDeviceOperation } from '@lobechat/local-file-shell/shell';

import type { resolveToken } from '../../auth/resolveToken';
import type { CliMaintenance } from '../../daemon/maintenance';
import { appendLog } from '../../daemon/manager';
import type { WorkQueue } from '../../daemon/workQueue';
import type { ActivityReporter } from '../../device/activityHook';
import { spawnHeteroAgentRun } from '../../device/agentRun';
import { runDelegatedAgent } from '../../device/delegatedRun';
import { handleExecSessionOpen } from '../../device/execRelay';
import { runDeviceMcp } from '../../device/loopMcp';
import { executeDeviceMcpCall } from '../../device/mcp';
import { redeemRunCredentials } from '../../device/runCredentials';
import { collectSystemInfo } from '../../device/systemInfo';
import { executeToolCall } from '../../tools';
import { executeBrowserCall, type resolveBrowserDevice } from '../../tools/browser';
import { executeComputerUseCall, type resolveComputerUseDevice } from '../../tools/computerUse';
import { log } from '../../utils/logger';
import { prepareCompletionReply } from './completionWatch';

/** Everything a gateway connection's request handlers need from the host process. */
export interface GatewayHandlerContext {
  /** Present when `LOBEHUB_DEVICE_ACTIVITY_COMMAND` reports this device's work. */
  activity?: ActivityReporter;
  /** Present when an `agent-browser` binary enabled the browser tool on this device. */
  browser?: Awaited<ReturnType<typeof resolveBrowserDevice>>;
  /** Present when `--auv` enabled Computer Use on this device. */
  computerUse?: Awaited<ReturnType<typeof resolveComputerUseDevice>>;
  /** Signed-in, dedicated Go device connection. */
  delegated?: boolean;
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

/**
 * How long after its last tool call a conversation may still count on what this process keeps for
 * it: MCP sessions with their state, output of finished commands, operation scopes. As long as
 * the device's MCP runtime keeps an idle session.
 */
const TOOL_SESSION_IDLE_MS = 30 * 60 * 1000;

const EXTERNAL_ONLY_REFUSAL =
  'This device is connected for external agents only (lh connect external); it does not run other remote operations.';

export function bindGatewayClientHandlers(
  client: GatewayClient,
  ctx: GatewayHandlerContext,
  connectionWorkspaceId?: string,
) {
  const {
    activity,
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

  // Each connection owns its own opaque request IDs. A cancellation is
  // advisory and never grants authority to start or replay a dispatch.
  const activeMcp = new Map<string, AbortController>();
  if (ctx.delegated && !externalOnly) {
    client.setCapabilities({ loopMcpV1: true });
    client.on('tool_call_cancel', ({ requestId }) => activeMcp.get(requestId)?.abort());
  }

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
  client.on('tool_call_request', async (request: ToolCallRequestMessage) => {
    recordRequest();
    const endActivity = activity?.begin();
    const { operationId, requestId, timeout, toolCall } = request;
    if (toolCall.identifier === 'lobe-device-mcp') {
      // Do not log a one-shot redemption proof, arguments or MCP output.
      try {
        const deviceId = client.currentDeviceId;
        if (!ctx.delegated || externalOnly || !deviceId) throw new Error('Unsupported device.');
        if (!requestId || activeMcp.has(requestId)) return;
        const stop = new AbortController();
        activeMcp.set(requestId, stop);
        const connection = watchConnectionLoss(client);
        try {
          await work.run('request', () =>
            runDeviceMcp(request, {
              deviceId,
              client,
              workspaceId: connectionWorkspaceId,
              getAuth: getToolAuth,
              signal: connection.signal,
              cancel: stop.signal,
            }),
          );
        } finally {
          activeMcp.delete(requestId);
          connection.dispose();
        }
      } catch {
        error('A bound MCP dispatch was not acknowledged.');
      } finally {
        endActivity?.();
      }
      return;
    }
    if (toolCall.identifier === 'lobe-heterogeneous-agent' && toolCall.apiName === 'runAgent') {
      // Keep session ids, prompts and credentials out of the normal tool logger.
      try {
        const deviceId = client.currentDeviceId;
        if (!ctx.delegated || externalOnly || !deviceId)
          throw new Error('External execution disabled');
        await work.run('request', () =>
          runDelegatedAgent(request, {
            client,
            deviceId,
            getAuth,
            workspaceId: connectionWorkspaceId,
          }),
        );
      } catch {
        error('Delegated agent request was not acknowledged.');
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
      log.toolCall(
        toolCall.apiName,
        requestId,
        toolCall.identifier === 'lobe-device-skill' ? '{}' : toolCall.arguments,
        operationId,
      );
    }

    // Timed on the DEVICE's clock. The server can only see the whole dispatch
    // round trip, so reporting this back is what separates a slow tool from
    // slow transport.
    const startedAt = performance.now();
    const dispatch = async () => {
      const type = toolCall.type ?? 'tool';
      if (toolCall.identifier === 'lobe-device-skill') {
        if (
          !client.handlesLoopSkills ||
          externalOnly ||
          !operationId ||
          type !== 'tool' ||
          toolCall.apiName !== 'runCommand'
        )
          throw new Error('Unsupported device skill.');
        const { runLoopSkill } = await import('@lobechat/device-control/skill-directory');
        // Parse failures must not echo a signed archive link into the reply.
        let input: Record<string, unknown>;
        try {
          input = JSON.parse(toolCall.arguments);
        } catch {
          throw new Error('Invalid device skill.');
        }
        return runLoopSkill(input, (args) =>
          executeToolCall('runCommand', JSON.stringify(args), timeout, getToolAuth()),
        );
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
      if (client.handlesFileVersions && isDeviceFileWrite(toolCall.apiName)) {
        assertFileGrant(toolCall.apiName, JSON.parse(toolCall.arguments));
      }
      // Computer Use's `runCommand` shares its apiName with the shell tool, and
      // the browser's apis (`click`, `screenshot`, …) are routed by identifier too.
      return toolCall.identifier === COMPUTER_USE_IDENTIFIER
        ? executeComputerUseCall(computerUse, toolCall.apiName, toolCall.arguments, timeout)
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

    if (externalOnly && !MAINTENANCE_RPC_METHODS.has(method)) {
      client.sendRpcResponse({
        requestId,
        result: { error: EXTERNAL_ONLY_REFUSAL, success: false },
      });
      return;
    }

    const endActivity = activity?.begin();
    try {
      if (method === 'getFileVersion' && !client.handlesFileVersions)
        throw new Error('File inspection unavailable');
      const run = () =>
        method === 'getFileVersion'
          ? getFileVersion(params)
          : executeDeviceRpc(method, params, deps);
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
    try {
      const { serverUrl, token } = getAuth();
      const ack = await work.run('request', async () => {
        const credentials = request.credentialTicket
          ? await redeemRunCredentials(request.credentialTicket, serverUrl, token)
          : undefined;
        return spawnHeteroAgentRun(
          {
            agentEnv: request.agentEnv,
            agentId: request.agentId,
            agentType: request.agentType,
            assistantMessageId: request.assistantMessageId,
            args: request.args,
            builtinTools: request.builtinTools,
            callerTools: request.callerTools,
            claudeAccountRouting: request.claudeAccountRouting,
            claudeCodeEntrypoint: request.claudeCodeEntrypoint,
            codexAccountRouting: request.codexAccountRouting,
            collaborationMode: request.collaborationMode,
            credentials,
            cwd: request.cwd,
            denyToolPermissions: request.denyToolPermissions,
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
    if (externalOnly) {
      error(`Refused exec_session_open: ${EXTERNAL_ONLY_REFUSAL}`);
      return;
    }
    const endActivity = activity?.begin();
    try {
      await work.run('exec session', () =>
        handleExecSessionOpen(client.getGatewayUrl(), request, { error, info }),
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      error(`exec_session_open failed: ${reason}`);
    } finally {
      endActivity?.();
    }
  });
}
