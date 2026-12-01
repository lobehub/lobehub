import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { type CcTraceEntry, deriveCcTrace, parseCcTraceFile, readCcTrace } from './ccTrace';

const SENT = 1_000_000;

const line = (t: number, value: Record<string, unknown>): CcTraceEntry => ({
  line: JSON.stringify(value),
  t: SENT + t,
});
const delta = (t: number, delta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  line(t, { event: { delta, type: 'content_block_delta' }, type: 'stream_event', ...extra });

describe('deriveCcTrace', () => {
  it('marks spawn, init, the first output and the result of a hello turn', () => {
    const { marks, texts } = deriveCcTrace(
      [
        { event: 'start', t: SENT + 3000 },
        { event: 'spawn', t: SENT + 3040 },
        line(3500, { subtype: 'hook_started', type: 'system' }),
        line(4200, { subtype: 'init', type: 'system' }),
        delta(5000, { thinking: '', type: 'thinking_delta' }),
        delta(6100, { text: 'Hi', type: 'text_delta' }),
        line(6200, {
          message: { content: [{ text: 'Hi there.', type: 'text' }], id: 'm1' },
          type: 'assistant',
        }),
        line(6300, { is_error: false, subtype: 'success', type: 'result' }),
        { code: 0, event: 'exit', signal: null, t: SENT + 6400 },
      ],
      SENT,
    );
    expect(marks).toMatchObject({
      exit: 6400,
      exitCode: 0,
      firstLine: 3500,
      firstOutput: 6100,
      init: 4200,
      result: 6300,
      resultIsError: false,
      resultSubtype: 'success',
      shimStart: 3000,
      spawn: 3040,
    });
    expect(texts).toEqual(['Hi there.']);
  });

  it('marks the ask, the tool result and the next text of an approval turn', () => {
    const { marks } = deriveCcTrace(
      [
        // A resumed session's echoed history comes before any ask: not the tool result.
        line(100, { message: { content: [{ type: 'tool_result' }] }, type: 'user' }),
        line(200, { subtype: 'init', type: 'system' }),
        line(1000, {
          event: { content_block: { type: 'tool_use' }, type: 'content_block_start' },
          type: 'stream_event',
        }),
        line(1500, { request: { subtype: 'can_use_tool' }, type: 'control_request' }),
        line(4000, { message: { content: [{ type: 'tool_result' }] }, type: 'user' }),
        delta(5200, { thinking: 'ok', type: 'thinking_delta' }),
        delta(5600, { text: 'done', type: 'text_delta' }),
      ],
      SENT,
    );
    expect(marks).toMatchObject({
      ask: 1500,
      firstOutput: 1000,
      nextText: 5200,
      toolResult: 4000,
    });
  });

  it('ignores subagent lines except as the first line', () => {
    const { marks, texts } = deriveCcTrace(
      [
        delta(50, { text: 'sub', type: 'text_delta' }, { parent_tool_use_id: 'tu' }),
        line(60, {
          message: { content: [{ text: 'sub', type: 'text' }], id: 's1' },
          parent_tool_use_id: 'tu',
          type: 'assistant',
        }),
        delta(70, { text: 'main', type: 'text_delta' }),
      ],
      SENT,
    );
    expect(marks.firstLine).toBe(50);
    expect(marks.firstOutput).toBe(70);
    expect(texts).toEqual([]);
  });

  it('joins the text blocks of one message and keeps messages apart', () => {
    const assistant = (t: number, id: string, text: string) =>
      line(t, { message: { content: [{ text, type: 'text' }], id }, type: 'assistant' });
    const { texts } = deriveCcTrace(
      [assistant(1, 'm1', 'a'), assistant(2, 'm1', 'b'), assistant(3, 'm2', 'c')],
      SENT,
    );
    expect(texts).toEqual(['ab', 'c']);
  });
});

describe('parseCcTraceFile / readCcTrace', () => {
  it('skips torn lines and returns undefined without a trace', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cc-trace-'));
    writeFileSync(
      path.join(dir, 'op_1.jsonl'),
      `${JSON.stringify({ event: 'spawn', t: SENT + 10 })}\n{"line":"x","t"\n`,
    );
    expect(parseCcTraceFile(`{"t":1}\nnot json\n{"x":1}\n`)).toEqual([{ t: 1 }]);
    // Operation ids are sanitized the same way the shim names the file.
    expect(readCcTrace(dir, 'op:1', SENT)?.marks.spawn).toBe(10);
    expect(readCcTrace(dir, 'op_missing', SENT)).toBeUndefined();
  });
});
