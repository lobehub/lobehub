import { describe, expect, it } from 'vitest';

import type { HostOperation } from '../host/operation';
import type { WrittenRow } from './journal';
import { latestPart, runEvents } from './runEvents';

const began = 1_767_225_600_000;
const operation = (status: string) =>
  ({
    createdAt: new Date(began),
    error: null,
    id: 'op',
    status,
    updatedAt: new Date(began),
  }) as unknown as HostOperation;
const row = (second: number, values: Partial<WrittenRow>) => {
  const time = new Date(began + second * 1000);
  return {
    at: String(BigInt(time.getTime()) * 1000n),
    callId: null,
    content: '',
    createdAt: time,
    error: null,
    id: `row ${second}`,
    intervention: null,
    metadata: {},
    reasoning: null,
    role: 'assistant',
    state: null,
    tool: null,
    tools: null,
    updatedAt: time,
    ...values,
  } as WrittenRow;
};
const says = (second: number, content: string, ...calls: string[]) =>
  row(second, { content, tools: calls.length > 0 ? (calls.map((id) => ({ id })) as never) : null });
const calls = (second: number, callId: string, values: Partial<WrittenRow> = {}) =>
  row(second, {
    callId,
    role: 'tool',
    tool: { apiName: callId, arguments: '{}', identifier: 'tool', type: 'builtin' },
    ...values,
  });
/** The same call once it is over. */
const ran = (call: WrittenRow, content = 'Done'): WrittenRow => ({
  ...call,
  content,
  metadata: { ...call.metadata, toolExecutionTimeMs: 5 } as never,
});
const decided = (
  call: WrittenRow,
  status: 'approved' | 'rejected',
  resolutionRequestId: string,
): WrittenRow => ({
  ...call,
  intervention: { ...call.intervention, resolutionRequestId, status } as never,
});
const held = { intervention: { batchId: 'batch', status: 'pending' } as never };

/** Reads on from what it has, as a client does. */
const reader = (cursor = '0') => {
  const isAfter = (id: string) => {
    if (!/^\d/.test(cursor)) return true;
    const [a, b] = id.split('-').map(BigInt);
    const [c, d = 0n] = cursor.split('-').map(BigInt);
    return a > c || (a === c && b > d);
  };
  return (status: string, rows: WrittenRow[], live?: { messageId: string; text: string }) =>
    runEvents(operation(status), rows, live as never, cursor).map(
      ({ data, id, stepIndex, type }) => {
        expect(isAfter(id!), `${id} after ${cursor}`).toBe(true);
        cursor = id!;
        const about =
          data.content ??
          data.finalContent ??
          data.payload?.toolCalling.id ??
          data.toolCalling?.id ??
          data.reason ??
          data.llmCalls;
        return [stepIndex, type, about].filter((part) => part !== undefined).join(' ');
      },
    );
};
const start = ['0 agent_runtime_init', '0 step_start 0'];
const end = (step: number, llmCalls: number) => [
  `${step} step_start ${llmCalls}`,
  `${step} step_complete`,
  `${step} agent_runtime_end done`,
];

describe('the events of a run for the public API', () => {
  it('tell an answer as it grows, and tell it anew when the model was asked again', () => {
    const read = reader();
    const empty = says(1, '...');
    const live = (text: string) => ({ messageId: empty.id, text });
    expect(read('running', [empty], live('A first'))).toEqual([...start, '0 stream_chunk A first']);
    expect(read('running', [empty], live('A first try'))).toEqual(['0 stream_chunk  try']);
    expect(read('running', [empty], live('Another'))).toEqual(['0 stream_chunk Another']);
    // It may as well have been cut, which only the end of the run tells.
    expect(read('running', [says(1, 'Another one')])).toEqual(['0 stream_chunk  one']);
    expect(read('done', [says(1, 'Another one')])).toEqual([
      '0 stream_end Another one',
      '0 step_complete 1',
      ...end(1, 1),
    ]);
    expect(read('done', [says(1, 'Another one')])).toEqual([]);
  });

  it('do not call an answer complete that was cut', () => {
    expect(reader()('interrupted', [says(1, 'Half')])).toEqual([
      ...start,
      '0 stream_chunk Half',
      '0 agent_runtime_end interrupted',
    ]);
  });

  it('tell the end of each call when it comes, in whatever order', () => {
    const read = reader();
    const asks = says(1, '', 'a', 'b', 'c');
    const [a, b, c] = [calls(2, 'a'), calls(3, 'b'), calls(4, 'c')];
    expect(read('running', [asks, a, b, c])).toEqual([
      ...start,
      '0 stream_end ',
      '0 step_complete 1',
      '1 step_start 1',
      '1 tool_start a',
      '1 tool_start b',
      '1 tool_start c',
    ]);
    expect(read('running', [asks, a, b, ran(c)])).toEqual(['1 tool_end c']);
    expect(read('running', [asks, ran(a), b, ran(c)])).toEqual(['1 tool_end a']);
    expect(read('running', [asks, ran(a), b, ran(c)])).toEqual([]);
    expect(read('running', [asks, ran(a), ran(b), ran(c)])).toEqual([
      '1 tool_end b',
      '1 step_complete 1',
    ]);
  });

  it('have no end of a call that was stopped with the run', () => {
    const aborted = { content: 'Stopped', intervention: { status: 'aborted' } as never };
    for (const call of [calls(2, 'a'), calls(2, 'a', aborted)])
      expect(reader()('interrupted', [says(1, '', 'a'), call]).slice(-2)).toEqual([
        '1 tool_start a',
        '1 agent_runtime_end interrupted',
      ]);
  });

  it('begin a new part with each answer of a person', () => {
    const asks = says(1, 'May I?', 'a', 'b');
    const [a, b] = [calls(2, 'a', held), calls(3, 'b', held)];
    const read = reader();
    const waits = ['1 step_start 1', '1 step_start', '1 agent_runtime_end waiting_for_human'];
    const first = [...start, '0 stream_chunk May I?', '0 stream_end May I?', '0 step_complete 1'];
    expect(read('waiting_for_human', [asks, a, b])).toEqual([...first, ...waits]);

    // The second one first.
    const allowed = decided(b, 'approved', 'one');
    const makes = ['0 agent_runtime_init', '0 step_start 0', '0 tool_start b'];
    expect(read('running', [asks, a, allowed])).toEqual(makes);
    const done = ran(allowed);
    expect(read('waiting_for_human', [asks, a, done])).toEqual([
      '0 tool_end b',
      '0 step_complete 0',
      '1 step_start 0',
      '1 step_start',
      '1 agent_runtime_end waiting_for_human',
    ]);

    // What a person refused is never made.
    const refused = {
      ...decided(a, 'rejected', 'two'),
      content: 'No',
      updatedAt: new Date(began + 60_000),
    };
    const last = says(70, 'Fine');
    const rest = [
      '0 agent_runtime_init',
      '0 step_start 0',
      '0 stream_chunk Fine',
      '0 stream_end Fine',
      '0 step_complete 1',
      ...end(1, 1),
    ];
    const rows = [asks, refused, done, last];
    expect(read('done', rows)).toEqual(rest);

    // Who says nothing of an event reads from the last answer, as if it were a run of its own.
    expect(reader(latestPart)('done', rows)).toEqual(rest);
    const all = reader()('done', rows);
    expect(all.slice(0, first.length)).toEqual(first);
    expect(all.filter((event) => event.includes('agent_runtime_init'))).toHaveLength(3);
    expect(all.slice(-rest.length)).toEqual(rest);
  });

  it('go on to the end when messages are deleted meanwhile', () => {
    const read = reader();
    const asks = says(1, '', 'a', 'b');
    const last = says(5, 'Fine');
    read('running', [asks, ran(calls(2, 'a')), calls(3, 'b')]);
    expect(read('done', [asks, ran(calls(3, 'b')), last]).at(-1)).toMatch(
      /agent_runtime_end done$/,
    );
    const other = reader();
    other('running', [asks, calls(2, 'a')]);
    expect(other('done', []).at(-1)).toBe('0 agent_runtime_end done');
  });
});
