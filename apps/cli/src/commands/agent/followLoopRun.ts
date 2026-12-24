import { setTimeout as delay } from 'node:timers/promises';

import {
  type AgentStreamEvent,
  GatewayMuxClient,
  LoopLlmCalls,
  type OperationSubscription,
} from '@lobechat/agent-gateway-client';
import type { LoopViewSnapshot } from '@lobechat/types';

import { readLoopView } from '../../api/agentLoop';
import type { TrpcClient } from '../../api/client';
import { cliVersion } from '../../pkg';
import { type AgentRunOutcome, classifyRunStatus } from '../../utils/agentRunOutcome';
import { createRenderContext, replayAgentEvents } from '../../utils/agentStream';
import { log } from '../../utils/logger';

interface Options {
  json?: boolean;
  jsonl?: boolean;
  signal?: AbortSignal;
  verbose?: boolean;
}

function outcome(view: LoopViewSnapshot): AgentRunOutcome | undefined {
  const kind = classifyRunStatus(view.status);
  if (kind && kind !== 'active') return { kind, status: view.status };
}

/** Render a continuous prefix only. Replay and snapshot recovery may overlap
 * UTF-8 wire offsets, or a model retry may start a different request. */
function outputFor(operationId: string, options: Options, isReplaying: () => boolean) {
  const events: AgentStreamEvent[] = [];
  const rendering = createRenderContext();
  type Prefix = { llmCallId?: string; bytes: number; replace: boolean; text: string };
  const seen = new Map<string, Prefix>();
  /** The requests made for each message. */
  const requests = new Map<string, LoopLlmCalls>();
  const requestsOf = (messageId: string) => {
    const known = requests.get(messageId) ?? new LoopLlmCalls(isReplaying);
    requests.set(messageId, known);
    return known;
  };
  const select = (messageId: string, llmCallId?: string) => {
    const previous = seen.get(messageId);
    if (previous && (!llmCallId || previous.llmCallId === llmCallId)) return previous;
    const next = {
      llmCallId,
      bytes: 0,
      replace: !!previous?.text || !!previous?.replace,
      text: '',
    };
    seen.set(messageId, next);
    return next;
  };
  const emit = (event: AgentStreamEvent) => {
    if (options.jsonl) console.log(JSON.stringify(event));
    else if (options.json) events.push(event);
    else replayAgentEvents([event], { verbose: options.verbose }, rendering);
  };
  const event = (type: AgentStreamEvent['type'], data: unknown): AgentStreamEvent => ({
    data,
    operationId,
    stepIndex: 0,
    timestamp: Date.now(),
    type,
  });
  const append = (prefix: Prefix, wire: AgentStreamEvent, content: string) => {
    if (prefix.replace && !options.json && !options.jsonl) console.log();
    emit({
      ...wire,
      data: {
        ...wire.data,
        content,
        replace: prefix.replace || undefined,
        textOffset: prefix.bytes,
      },
    });
    prefix.text += content;
    prefix.bytes += Buffer.byteLength(content);
    prefix.replace = false;
  };
  const forward = (wire: AgentStreamEvent) => {
    const data = wire.data ?? {};
    const { llmCallId } = data;
    const started = wire.type === 'stream_start' && data.assistantMessage?.id;
    if (typeof started === 'string') {
      if (llmCallId && !requestsOf(started).start(llmCallId)) return true;
      select(started, llmCallId);
    } else if (llmCallId && [...requests.values()].some((known) => known.isPast(llmCallId)))
      return true;
    if (wire.type !== 'stream_chunk' || data.chunkType !== 'text') {
      emit(wire);
      return true;
    }
    const { content, messageId, textOffset } = data;
    if (
      typeof content !== 'string' ||
      typeof messageId !== 'string' ||
      !Number.isSafeInteger(textOffset) ||
      textOffset < 0 ||
      /[\uD800-\uDFFF]/u.test(content)
    )
      return false;
    const existing = seen.get(messageId);
    // An unknown request needs a start marker or a host read. A late chunk
    // must not displace the currently displayed retry.
    if (existing?.llmCallId && llmCallId !== existing.llmCallId) return false;
    if (llmCallId) requestsOf(messageId).see(llmCallId);
    const prefix = select(messageId, llmCallId);
    if (textOffset > prefix.bytes) return false;
    const overlap = prefix.bytes - textOffset;
    if (!overlap) {
      append(prefix, wire, content);
      return true;
    }
    const bytes = Buffer.from(content);
    const known = Buffer.from(prefix.text).subarray(textOffset, textOffset + bytes.length);
    if (!known.equals(bytes.subarray(0, overlap))) return false;
    if (overlap < bytes.length) append(prefix, wire, bytes.subarray(overlap).toString());
    return true;
  };
  return {
    forward,
    snapshot(view: LoopViewSnapshot, final?: AgentRunOutcome) {
      if (view.messageId && (!view.llmCallId || requestsOf(view.messageId).see(view.llmCallId))) {
        const prefix = select(view.messageId, view.llmCallId);
        const text = view.text;
        if (text !== prefix.text && (text.startsWith(prefix.text) || final)) {
          if (!text.startsWith(prefix.text)) {
            prefix.replace = true;
            prefix.text = '';
            prefix.bytes = 0;
          }
          append(
            prefix,
            event('stream_chunk', {
              llmCallId: view.llmCallId,
              chunkType: 'text',
              messageId: view.messageId,
            }),
            text.slice(prefix.text.length),
          );
        }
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
  let replaying = true;
  const output = outputFor(operationId, options, () => replaying);
  const signal = options.signal;
  let mux: GatewayMuxClient | undefined;
  let subscription: OperationSubscription | undefined;
  let attempted = false;
  let waiting: AbortController | undefined;
  let requested = true;
  let misses = 0;
  const refresh = () => {
    requested = true;
    waiting?.abort();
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
    subscription.on('connected', () => {
      replaying = true;
      refresh();
    });
    subscription.on('resume_complete', ({ pending }) => {
      if (!pending) replaying = false;
      refresh();
    });
    subscription.on('session_complete', refresh);
    subscription.on('auth_failed', refresh);
    subscription.on('agent_event', (event) => {
      if (event.operationId !== operationId) return;
      if (
        [
          'stream_start',
          'stream_chunk',
          'stream_end',
          'stream_retry',
          'tool_start',
          'tool_end',
          'tool_progress',
          'tool_approval_required',
          'tool_approval_resolved',
          'step_start',
          'step_complete',
          'reasoning_start',
          'reasoning_end',
        ].includes(event.type)
      ) {
        if (!output.forward(event)) refresh();
      } else if (event.type === 'loop_view') {
        if (['history.committed', 'result.available', 'turn.updated'].includes(event.data?.kind))
          refresh();
      } else if (event.type === 'agent_runtime_end' || event.type === 'error') refresh();
    });
  };
  try {
    while (!signal?.aborted) {
      if (!requested) {
        waiting = new AbortController();
        try {
          await delay(subscription?.active ? 10_000 : 2000, undefined, { signal: waiting.signal });
        } catch (error) {
          if (!waiting.signal.aborted) throw error;
        } finally {
          waiting = undefined;
        }
      }
      if (signal?.aborted) break;
      requested = false;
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
