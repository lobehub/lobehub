import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { LoopBrowserTiming } from '@lobechat/types';

import { sampleLimit, saveLoopClocks, takeLoopClock } from './loopTimingHandoff';

type Report = (timing: LoopBrowserTiming) => Promise<unknown>;

interface Sample {
  appliedMs?: number;
  elapsed: () => number;
  exitMs?: number;
  flush: () => void;
  messageId?: string;
  operationId: string;
  origin: number;
  terminalMs?: number;
  timer?: ReturnType<typeof setTimeout>;
  value: Omit<LoopBrowserTiming, 'terminalMs' | 'appliedMs' | 'exitMs'>;
}

// Only initiating composers own a sample. No conversation data is retained.
const operations = new Map<string, Sample>();
const bubbles = new Map<string, Sample>();
function stashOnExit(event: PageTransitionEvent) {
  if (event.persisted) return;
  // A terminal operation will not re-subscribe in the next document. Preserve
  // what was observed before navigation, including a pending history update.
  for (const sample of operations.values()) {
    if (sample.terminalMs === undefined) continue;
    if (sample.appliedMs === undefined) sample.exitMs = sample.elapsed();
    sample.flush();
  }
  const entries = [...operations.values()]
    .filter((s) => s.terminalMs === undefined)
    .map((s) => ({
      operationId: s.operationId,
      origin: s.origin,
      value: { ...s.value, reloadMs: s.value.reloadMs ?? s.elapsed() },
    }));
  saveLoopClocks(entries);
}

function detach(sample: Sample) {
  clearTimeout(sample.timer);
  operations.delete(sample.operationId);
  if (!operations.size) globalThis.removeEventListener?.('pagehide', stashOnExit, true);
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
  report: Report,
) {
  register(
    operationId,
    messageId,
    submittedAt,
    {
      requestMs: Math.round(requestAt - submittedAt),
      responseMs: Math.round(performance.now() - submittedAt),
    },
    report,
  );
}

export function resumeLoopTiming(operationId: string, report: Report) {
  if (operations.has(operationId)) return;
  const saved = takeLoopClock(operationId);
  if (!saved) return;
  // Each document has its own performance.now() zero. Translate the submit
  // instant once, then use the new document's monotonic clock.
  register(operationId, undefined, saved.origin - performance.timeOrigin, saved.value, report);
}

function register(
  operationId: string,
  messageId: string | undefined,
  submittedAt: number,
  value: Sample['value'],
  report: Report,
) {
  if (operations.has(operationId)) return;
  if (operations.size >= sampleLimit) detach(operations.values().next().value!);
  if (!operations.size) globalThis.addEventListener?.('pagehide', stashOnExit, true);
  const sample: Sample = {
    operationId,
    origin: performance.timeOrigin + submittedAt,
    elapsed: () => Math.round(performance.now() - submittedAt),
    value,
    flush: () => {
      if (operations.get(operationId) !== sample) return;
      const { terminalMs, appliedMs, exitMs } = sample;
      detach(sample);
      if (terminalMs !== undefined && (appliedMs !== undefined || exitMs !== undefined)) {
        const end = appliedMs !== undefined ? { appliedMs } : { exitMs };
        // Start the keepalive request inside pagehide. A later microtask
        // may never run. Both validation and transport errors are optional.
        const send = async () => report({ ...sample.value, terminalMs, ...end });
        void send().catch(() => {});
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
  if (!sample || sample.terminalMs !== undefined) return;
  clearTimeout(sample.timer);
  sample.timer = undefined;
  sample.value.readyMs ??= sample.elapsed();
}

export function loopFrame(operationId: string, event: AgentStreamEvent, terminal: boolean) {
  const sample = operations.get(operationId);
  if (!sample || sample.terminalMs !== undefined) return;
  const { value, elapsed } = sample;
  if (sample.timer !== undefined) {
    clearTimeout(sample.timer);
    sample.timer = undefined;
  }
  value.frameMs ??= elapsed();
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
