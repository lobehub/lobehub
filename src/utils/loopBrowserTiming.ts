import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { LoopBrowserTiming } from '@lobechat/types';

interface Sample {
  appliedMs?: number;
  elapsed: () => number;
  flush: () => void;
  messageId?: string;
  operationId: string;
  terminalMs?: number;
  timer?: ReturnType<typeof setTimeout>;
  value: Omit<LoopBrowserTiming, 'terminalMs' | 'appliedMs'>;
}

// Only initiating composers own a sample. No conversation data is retained.
const operations = new Map<string, Sample>();
const bubbles = new Map<string, Sample>();
function detach(sample: Sample) {
  clearTimeout(sample.timer);
  operations.delete(sample.operationId);
  if (sample.messageId && bubbles.get(sample.messageId) === sample)
    bubbles.delete(sample.messageId);
}
function trackBubble(sample: Sample, messageId?: string) {
  if (!messageId || sample.messageId === messageId || sample.value.paintMs !== undefined) return;
  if (sample.messageId && bubbles.get(sample.messageId) === sample)
    bubbles.delete(sample.messageId);
  sample.messageId = messageId;
  bubbles.set(messageId, sample);
}

export function beginLoopTiming(
  operationId: string,
  messageId: string | undefined,
  submittedAt: number,
  requestAt: number,
  report: (timing: LoopBrowserTiming) => Promise<unknown>,
) {
  if (operations.has(operationId)) return;
  if (operations.size >= 64) detach(operations.values().next().value!);
  const elapsed = () => Math.round(performance.now() - submittedAt);
  const sample: Sample = {
    operationId,
    elapsed,
    value: { requestMs: Math.round(requestAt - submittedAt), responseMs: elapsed() },
    flush: () => {
      if (operations.get(operationId) !== sample) return;
      const { terminalMs, appliedMs } = sample;
      detach(sample);
      if (terminalMs !== undefined && appliedMs !== undefined) {
        // Diagnostics must never delay terminal UI, history, or follow-ups.
        void Promise.resolve()
          .then(() => report({ ...sample.value, terminalMs, appliedMs }))
          .catch(() => {});
      }
    },
  };
  // A failed handoff can be abandoned before a socket is created.
  sample.timer = setTimeout(sample.flush, 60_000);
  operations.set(operationId, sample);
  trackBubble(sample, messageId);
}

export function loopSocketReady(operationId: string) {
  const sample = operations.get(operationId);
  if (!sample || sample.terminalMs !== undefined || sample.value.readyMs !== undefined) return;
  clearTimeout(sample.timer);
  sample.timer = undefined;
  sample.value.readyMs = sample.elapsed();
}

export function loopFrame(operationId: string, event: AgentStreamEvent, terminal: boolean) {
  const sample = operations.get(operationId);
  if (!sample || sample.terminalMs !== undefined) return;
  const { value, elapsed } = sample;
  if (value.frameMs === undefined) {
    clearTimeout(sample.timer);
    sample.timer = undefined;
    value.frameMs = elapsed();
  }
  if (event.type === 'stream_start') trackBubble(sample, event.data?.assistantMessage?.id);
  if (
    event.type === 'stream_chunk' &&
    event.data?.chunkType === 'text' &&
    typeof event.data.content === 'string' &&
    event.data.content.length > 0
  ) {
    value.textMs ??= elapsed();
    trackBubble(sample, event.data.messageId);
  }
  if (terminal) sample.terminalMs = elapsed();
}

/** React has committed actual assistant text. Cross a frame boundary before
 * measuring the first paint opportunity. Hidden tabs have no paint sample. */
export function loopTextCommitted(messageId: string) {
  const sample = bubbles.get(messageId);
  if (!sample || document.visibilityState !== 'visible' || !globalThis.requestAnimationFrame)
    return;
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      if (bubbles.get(messageId) !== sample || document.visibilityState !== 'visible') return;
      const ms = sample.elapsed();
      if (sample.appliedMs !== undefined && ms > sample.appliedMs + 1000) return;
      sample.value.paintMs ??= ms;
      bubbles.delete(messageId);
      if (sample.appliedMs !== undefined) sample.flush();
    });
  });
  return () => cancelAnimationFrame(frame);
}

export function loopApplied(operationId: string) {
  const sample = operations.get(operationId);
  if (!sample || sample.appliedMs !== undefined) return;
  sample.appliedMs = sample.elapsed();
  // The final refresh can be the first renderable reply on a fast turn.
  clearTimeout(sample.timer);
  if (sample.value.paintMs !== undefined || document.visibilityState !== 'visible') sample.flush();
  else sample.timer = setTimeout(sample.flush, 1000);
}

export function closeLoopTiming(operationId: string) {
  const sample = operations.get(operationId);
  if (!sample) return;
  // The mux can close while the queued terminal handler awaits history.
  if (sample.terminalMs !== undefined) sample.timer ??= setTimeout(sample.flush, 60_000);
  else detach(sample);
}
