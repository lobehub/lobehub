import {
  type AgentStreamEvent,
  GatewayMuxClient,
  type OperationSubscription,
} from '@lobechat/agent-gateway-client';
import type { LoopViewSnapshot } from '@lobechat/types';

import { readLoopView } from '../../api/agentLoop';
import type { TrpcClient } from '../../api/client';
import { cliVersion } from '../../pkg';
import { type AgentRunOutcome, classifyRunStatus } from '../../utils/agentRunOutcome';
import { replayAgentEvents } from '../../utils/agentStream';
import { log } from '../../utils/logger';

interface Options {
  json?: boolean;
  jsonl?: boolean;
  signal?: AbortSignal;
  verbose?: boolean;
}

function outcome(view: LoopViewSnapshot): AgentRunOutcome | undefined {
  if (
    (view.status === 'parked' || view.status === 'waiting') &&
    view.pendingActions.some((action) => action.status === 'pending')
  ) {
    return { kind: 'waiting_for_human', status: 'waiting_for_human' };
  }
  const kind = classifyRunStatus(view.status);
  if (kind && kind !== 'active') return { kind, status: view.status };
}

/** Render a continuous prefix only. Replay and snapshot recovery may overlap
 * UTF-8 wire offsets, or a model retry may start a different attempt. */
function outputFor(operationId: string, options: Options) {
  const events: AgentStreamEvent[] = [];
  const seen = new Map<string, string>();
  const emit = (event: AgentStreamEvent) => {
    if (options.jsonl) console.log(JSON.stringify(event));
    else if (options.json) events.push(event);
    else replayAgentEvents([event], { verbose: options.verbose });
  };
  const event = (type: AgentStreamEvent['type'], data: unknown): AgentStreamEvent => ({
    data,
    operationId,
    stepIndex: 0,
    timestamp: Date.now(),
    type,
  });
  const chunk = (wire: AgentStreamEvent) => {
    const data = wire.data;
    if (
      data?.chunkType !== 'text' ||
      typeof data.content !== 'string' ||
      typeof data.messageId !== 'string'
    )
      return false;
    const text = seen.get(data.messageId) ?? '';
    const offset = Buffer.byteLength(text);
    if (data.textOffset !== offset)
      return Number.isSafeInteger(data.textOffset) && data.textOffset < offset;
    emit(wire);
    seen.set(data.messageId, text + data.content);
    return true;
  };
  return {
    chunk,
    snapshot(view: LoopViewSnapshot, final?: AgentRunOutcome) {
      const text = seen.get(view.messageId) ?? '';
      if (view.text && view.text !== text && (view.text.startsWith(text) || final)) {
        // A snapshot may have replaced an abandoned attempt. Preserve the
        // boundary for JSON consumers and make the correction explicit on TTY.
        const replacement = !view.text.startsWith(text);
        if (replacement && !options.json) console.log();
        emit(
          event('stream_chunk', {
            attemptId: view.attemptId,
            chunkType: 'text',
            content: replacement ? view.text : view.text.slice(text.length),
            messageId: view.messageId,
            replace: replacement || undefined,
            textOffset: replacement ? 0 : Buffer.byteLength(text),
          }),
        );
        seen.set(view.messageId, view.text);
      }
      if (final)
        emit(event('agent_runtime_end', { historyRev: view.historyRev, reason: final.status }));
    },
    flush() {
      if (options.json && !options.jsonl) console.log(JSON.stringify(events, null, 2));
    },
  };
}

/** Go operations are recovered from the authorized view. Never open the
 * legacy journal or pass a CLI credential to a gateway. Terminal events are
 * hints until the host confirms the durable result. */
export async function followLoopRun(
  client: TrpcClient,
  operationId: string,
  options: Options = {},
): Promise<AgentRunOutcome> {
  const output = outputFor(operationId, options);
  const signal = options.signal;
  let mux: GatewayMuxClient | undefined;
  let subscription: OperationSubscription | undefined;
  let attempted = false;
  let wake: (() => void) | undefined;
  let requested = true;
  let misses = 0;
  const refresh = () => {
    requested = true;
    wake?.();
  };
  signal?.addEventListener('abort', refresh, { once: true });
  const subscribe = async () => {
    attempted = true;
    const cfg = await client.config.getGlobalConfig.query(undefined, {
      signal: AbortSignal.timeout(5000),
    });
    const gatewayUrl = cfg.serverConfig.goAgentGatewayUrl;
    if (!gatewayUrl || signal?.aborted) return;
    mux = new GatewayMuxClient({
      clientVersion: cliVersion,
      connectTimeoutMs: 5000,
      gatewayUrl,
      getToken: async () =>
        (
          await client.aiAgent.issueGatewayUserToken.query(
            { engine: 'go-v1', operationId },
            { signal: AbortSignal.timeout(5000) },
          )
        ).token,
    });
    mux.on('unavailable', refresh);
    subscription = mux.subscribe(operationId);
    subscription.on('connected', refresh);
    subscription.on('resume_complete', refresh);
    subscription.on('session_complete', refresh);
    subscription.on('auth_failed', refresh);
    subscription.on('agent_event', (event) => {
      if (event.operationId !== operationId) return;
      if (event.type === 'stream_chunk') {
        if (!output.chunk(event)) refresh();
      } else if (event.type === 'loop_view') {
        if (
          ['action.updated', 'history.committed', 'result.available', 'turn.updated'].includes(
            event.data?.kind,
          )
        )
          refresh();
      } else if (event.type === 'agent_runtime_end' || event.type === 'error') refresh();
    });
  };
  try {
    while (!signal?.aborted) {
      if (!requested)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, subscription?.active ? 10_000 : 2000);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      if (signal?.aborted) break;
      requested = false;
      wake = undefined;
      let view: LoopViewSnapshot;
      try {
        view = await readLoopView(operationId, signal);
        misses = 0;
      } catch {
        if (++misses >= 3) {
          log.error(`Could not confirm the result of ${operationId}.`);
          break;
        }
        continue;
      }
      const final = outcome(view);
      output.snapshot(view, final);
      if (final) return final;
      if (!attempted)
        await subscribe().catch(() =>
          log.debug('Gateway unavailable. Following the authorized turn view.'),
        );
    }
    return { kind: 'unknown' };
  } finally {
    signal?.removeEventListener('abort', refresh);
    subscription?.unsubscribe();
    mux?.disconnect();
    output.flush();
  }
}
