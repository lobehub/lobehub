/**
 * Reads the per-operation trace the `ccShim/claude` wrapper writes on a local
 * device and turns it into marks on the bench's clock (ms since the turn's
 * send), so a turn splits into Claude Code's own time and the pipeline's.
 */
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** One entry of the shim's JSONL trace; see `ccShim/traceClaude.mjs`. */
export interface CcTraceEntry {
  code?: number | null;
  event?: 'error' | 'exit' | 'spawn' | 'start';
  /** One Claude Code stdout line (stream-json). */
  line?: string;
  signal?: string | null;
  /** Epoch ms when the shim read the line or saw the event. */
  t: number;
}

/**
 * Claude Code's side of a turn, in ms since the turn's send. Only the main
 * agent counts: subagent lines (`parent_tool_use_id` set) are skipped.
 */
export interface CcMarks {
  /** The permission request (`control_request` / `can_use_tool`). */
  ask?: number;
  /** Claude Code's process exited. */
  exit?: number;
  exitCode?: number | null;
  exitSignal?: string | null;
  /** The first stdout line. */
  firstLine?: number;
  /** The first text, reasoning or tool call Claude Code streamed. */
  firstOutput?: number;
  /** `system` / `init`: Claude Code finished starting (hooks, MCP) and calls the model next. */
  init?: number;
  /**
   * The first text or reasoning after the tool result, i.e. the model's answer
   * to it (what the Web's `nextTextAfterResolve` waits for).
   */
  nextText?: number;
  /** The `result` line that closes Claude Code's turn. */
  result?: number;
  resultIsError?: boolean;
  resultSubtype?: string;
  /** The wrapper's process started. */
  shimStart?: number;
  /** Claude Code's process is running. */
  spawn?: number;
  /** The first tool result after the permission request (or after the first tool call). */
  toolResult?: number;
}

export interface CcTrace {
  marks: CcMarks;
  /**
   * Main-agent assistant text, one entry per Claude Code message in order:
   * what the user should end up reading.
   */
  texts: string[];
}

/** Where the shim writes, unless `LOBEHUB_BENCH_CC_TRACE_DIR` says otherwise. */
export const defaultCcTraceDir = () =>
  process.env.LOBEHUB_BENCH_CC_TRACE_DIR || path.join(tmpdir(), 'lobehub-bench-cc-trace');

const traceFileOf = (dir: string, operationId: string) =>
  path.join(dir, `${operationId.replaceAll(/[^\w.-]/g, '_')}.jsonl`);

export const parseCcTraceFile = (text: string): CcTraceEntry[] =>
  text
    .split('\n')
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        const entry = JSON.parse(line);
        return typeof entry?.t === 'number' ? [entry as CcTraceEntry] : [];
      } catch {
        return [];
      }
    });

const isNonEmpty = (value: unknown) => typeof value === 'string' && value.length > 0;

/** What a stream-json line puts in front of the reader, if anything. */
const outputKind = (line: Record<string, any>): 'reasoning' | 'text' | 'tool' | undefined => {
  if (line.type !== 'stream_event') return undefined;
  const event = line.event ?? {};
  if (event.type === 'content_block_delta') {
    if (event.delta?.type === 'text_delta' && isNonEmpty(event.delta.text)) return 'text';
    if (event.delta?.type === 'thinking_delta' && isNonEmpty(event.delta.thinking))
      return 'reasoning';
  }
  if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use')
    return 'tool';
  return undefined;
};

const hasBlock = (line: Record<string, any>, type: string) =>
  Array.isArray(line.message?.content) &&
  line.message.content.some((block: { type?: string }) => block?.type === type);

/**
 * Derive the marks of one turn. `sentAtEpoch` is the bench's wall-clock send
 * time; the shim stamps with the same machine clock.
 */
export const deriveCcTrace = (entries: CcTraceEntry[], sentAtEpoch: number): CcTrace => {
  const marks: CcMarks = {};
  const since = (t: number) => t - sentAtEpoch;
  const textByMessage = new Map<string, string>();
  let toolCallAt: number | undefined;

  for (const entry of entries) {
    if (entry.event === 'start') marks.shimStart ??= since(entry.t);
    if (entry.event === 'spawn') marks.spawn ??= since(entry.t);
    if (entry.event === 'exit') {
      marks.exit ??= since(entry.t);
      if (marks.exitCode === undefined) {
        marks.exitCode = entry.code ?? null;
        marks.exitSignal = entry.signal ?? null;
      }
    }
    if (entry.line === undefined) continue;

    let line: Record<string, any>;
    try {
      line = JSON.parse(entry.line);
    } catch {
      continue;
    }
    const at = since(entry.t);
    marks.firstLine ??= at;
    if (line.parent_tool_use_id) continue;

    if (line.type === 'system' && line.subtype === 'init') marks.init ??= at;
    if (line.type === 'control_request' && line.request?.subtype === 'can_use_tool')
      marks.ask ??= at;
    if (line.type === 'result' && marks.result === undefined) {
      marks.result = at;
      marks.resultSubtype = line.subtype;
      marks.resultIsError = line.is_error === true;
    }

    const kind = outputKind(line);
    if (kind) marks.firstOutput ??= at;
    if (kind === 'tool') toolCallAt ??= at;

    // A tool result counts once Claude Code has asked (or called a tool, for a
    // turn that never asks), so a resumed session's echoed history does not.
    const toolAnchor = marks.ask ?? toolCallAt;
    if (
      toolAnchor !== undefined &&
      marks.toolResult === undefined &&
      line.type === 'user' &&
      hasBlock(line, 'tool_result')
    )
      marks.toolResult = at;
    if (
      marks.toolResult !== undefined &&
      marks.nextText === undefined &&
      (kind === 'text' || kind === 'reasoning')
    )
      marks.nextText = at;

    if (line.type === 'assistant' && typeof line.message?.id === 'string') {
      for (const block of line.message.content ?? []) {
        if (block?.type === 'text' && typeof block.text === 'string')
          textByMessage.set(
            line.message.id,
            (textByMessage.get(line.message.id) ?? '') + block.text,
          );
      }
    }
  }

  return { marks, texts: [...textByMessage.values()].filter((text) => text.length > 0) };
};

/** The trace of one operation, or `undefined` when the device ran no shim. */
export const readCcTrace = (
  dir: string,
  operationId: string,
  sentAtEpoch: number,
): CcTrace | undefined => {
  const file = traceFileOf(dir, operationId);
  if (!existsSync(file)) return undefined;
  const entries = parseCcTraceFile(readFileSync(file, 'utf8'));
  return entries.length > 0 ? deriveCcTrace(entries, sentAtEpoch) : undefined;
};
