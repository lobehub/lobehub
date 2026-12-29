import { unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { AskUserBridge } from '@lobechat/heterogeneous-agents/askUser';
import type {
  CallerToolBridge,
  LobeBuiltinMcpServer,
} from '@lobechat/heterogeneous-agents/builtinMcp';
import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';

import { getTrpcClient } from '../../api/client';
import type { CoalescingBatchIngester } from '../../utils/CoalescingBatchIngester';
import { startLobeCcMcpServer } from './builtinMcp';
import {
  type CallerToolResponseData,
  resolveCallerToolResponse,
  supportsCallerTools,
} from './callerTools';
import type { ClaimedPrewarm } from './prewarm';
import type { ResolvedPrompt } from './prompt';

// MCP and native Codex share the desktop's AskUserBridge. Requests flow
// through durable ingest to the question card; long-poll returns browser
// answers (and caller tool results) from the server's Redis stream to the
// blocked native callback. The bridge timeout bounds the wait, including
// native Codex requests.
export const startInterventionRelay = async ({
  agentType,
  codexAppServer,
  operationId,
  prewarmed,
  resolved,
  serverIngester,
}: {
  agentType: string;
  codexAppServer?: boolean;
  operationId: string;
  prewarmed?: Pick<
    ClaimedPrewarm,
    'askBridge' | 'askMcpConfigPath' | 'askOperationId' | 'askServer' | 'bridgeEvents'
  >;
  resolved: Pick<ResolvedPrompt, 'builtinTools' | 'callerTools' | 'handTools'>;
  serverIngester?: CoalescingBatchIngester;
}) => {
  if (!supportsCallerTools(agentType, resolved)) {
    throw new Error(
      `Caller tools, handTools, and builtinTools 'none' are not supported on ${agentType} agents yet`,
    );
  }
  let askServer: LobeBuiltinMcpServer | undefined;
  let askBridge: AskUserBridge | undefined;
  let callerToolBridge: CallerToolBridge | undefined;
  let askMcpConfigPath: string | undefined;
  const askPollAbort = new AbortController();
  const pause = (ms: number) =>
    delay(ms, undefined, { signal: askPollAbort.signal }).catch(() => undefined);
  const mcpAskUserProvider =
    agentType === 'claude-code' || agentType === 'qoder' ? agentType : undefined;
  const nativeAskUserProvider =
    agentType === 'antigravity' ||
    (agentType === 'codex' && codexAppServer) ||
    agentType === 'copilot' ||
    agentType === 'cursor' ||
    agentType === 'devin' ||
    agentType === 'droid'
      ? agentType
      : undefined;
  if (serverIngester && (mcpAskUserProvider || nativeAskUserProvider)) {
    if (prewarmed) {
      // Mounted before the claim, and already in the running agent's MCP config.
      ({ askBridge, askMcpConfigPath, askServer } = prewarmed);
    } else if (nativeAskUserProvider) {
      askBridge = new AskUserBridge(operationId, {
        identifier: nativeAskUserProvider === 'cursor' ? 'claude-code' : nativeAskUserProvider,
        provider: nativeAskUserProvider,
      });
    } else if (mcpAskUserProvider) {
      ({
        bridge: askBridge,
        callerToolBridge,
        configPath: askMcpConfigPath,
        server: askServer,
      } = await startLobeCcMcpServer(operationId, mcpAskUserProvider, {
        builtinTools: resolved.builtinTools,
        callerTools: resolved.callerTools,
        emit: (event) => serverIngester!.push(event),
        handTools: resolved.handTools,
      }));
    }

    // (i) Forward every bridge event into the same ordered durable ingest path
    // as CC's. Browser submit already XADDed a response for producer delivery,
    // but that is only transport acceptance. The bridge echo after resolve is
    // the producer ACK (producerAck=true + resolutionRequestId) that transitions
    // Cloud from `resolving` to terminal. Persistence de-dupes transitions by
    // (operationId, toolCallId, transition).
    void (async () => {
      for await (const event of prewarmed ? prewarmed.bridgeEvents() : askBridge!.events()) {
        serverIngester!.push(event as AgentStreamEvent);
      }
    })();

    // (ii) Long-poll the server for the user's answer — only while a question is
    // actually pending, so an idle run holds no server invocation.
    void (async () => {
      const client = await getTrpcClient();
      // Start at the beginning of this operation stream. A response can be
      // published after `pendingCount` flips but before the first XREAD; `$`
      // would skip that already-present response and strand the CLI until the
      // bridge timeout. Unknown/stale tool ids are harmless (`resolve` no-ops).
      let lastEventId = '0-0';
      while (!askPollAbort.signal.aborted) {
        if (askBridge!.pendingCount + (callerToolBridge?.pendingCount ?? 0) === 0) {
          await pause(200);
          continue;
        }
        try {
          const res = await client.aiAgent.waitInterventionResponse.query({
            lastEventId,
            operationId,
            ...(callerToolBridge && {
              types: ['agent_intervention_response', 'caller_tool_response'],
            }),
          });
          lastEventId = res.lastEventId;
          for (const event of res.events) {
            if (event.type === 'caller_tool_response') {
              if (callerToolBridge) {
                await resolveCallerToolResponse(
                  callerToolBridge,
                  event.data as CallerToolResponseData,
                );
              }
              continue;
            }
            const data = event.data as {
              cancelReason?: 'session_ended' | 'timeout' | 'user_cancelled';
              cancelled?: boolean;
              result?: unknown;
              resolutionRequestId?: string;
              toolCallId: string;
            };
            // Idempotent: resolve() no-ops on an unknown / already-settled id.
            askBridge!.resolve(data.toolCallId, {
              cancelReason: data.cancelReason,
              cancelled: data.cancelled,
              result: data.result,
              resolutionRequestId: data.resolutionRequestId,
            });
          }
        } catch {
          // Transient (server hiccup / token refresh) — back off and retry.
          // The bridge's 10-min timeout still bounds the overall wait.
          await pause(1000);
        }
      }
    })();
  }

  // Stop polling, cancel any in-flight pending (→ CC's tool returns cleanly),
  // close the server, drop the temp config. Best-effort: the process is about
  // to exit anyway.
  const dispose = async () => {
    askPollAbort.abort();
    if (askServer) {
      askServer.unregisterOperation(prewarmed?.askOperationId ?? operationId);
      await askServer.stop().catch(() => {});
    } else askBridge?.cancelAll('session_ended');
    if (askMcpConfigPath) await unlink(askMcpConfigPath).catch(() => {});
  };

  return { askBridge, askMcpConfigPath, dispose };
};
