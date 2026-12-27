import { describe, expect, it } from 'vitest';

import {
  applyCompressionToMessages,
  hasNonPersistedMessage,
  mergePersistedMessages,
} from './messagePersistence';

describe('hasNonPersistedMessage', () => {
  it('is false when every message has a DB id', () => {
    expect(
      hasNonPersistedMessage([
        { content: 'hi', id: 'm1', role: 'user' },
        { content: 'yo', id: 'm2', role: 'assistant' },
      ]),
    ).toBe(false);
  });

  it('is true when a message has no id (ephemeral / suppressed)', () => {
    expect(
      hasNonPersistedMessage([
        { content: 'persisted', id: 'm1', role: 'user' },
        // group-member supervisor instruction — never written to the DB
        { content: 'respond to the group', role: 'user' },
      ]),
    ).toBe(true);
  });

  it('is false for non-array / empty / nullish inputs', () => {
    expect(hasNonPersistedMessage(undefined)).toBe(false);
    expect(hasNonPersistedMessage(null)).toBe(false);
    expect(hasNonPersistedMessage([])).toBe(false);
    expect(hasNonPersistedMessage('nope')).toBe(false);
  });

  it('ignores malformed entries without a role', () => {
    expect(hasNonPersistedMessage([{ content: 'x' }, null, undefined])).toBe(false);
  });
});

const prompt = { content: 'do the task', role: 'user' };
const q1 = { content: 'Q1', id: 'q1', role: 'user' };
const a1 = { content: 'A1', id: 'a1', role: 'assistant' };
/** An answer exactly as the model wrote it. */
const step = {
  content: '',
  id: 's1',
  role: 'assistant',
  tool_calls: [
    {
      function: { arguments: '{}', name: 'raw_name' },
      id: 'c1',
      thoughtSignature: 'signature',
      type: 'function',
    },
    { function: { arguments: '{}', name: 'raw_name' }, id: 'c2', type: 'function' },
  ],
};
const stored = (message: { id: string; role: string }, extra: Record<string, unknown> = {}) => ({
  ...message,
  createdAt: 1,
  ...extra,
});
const storedStep = stored({ id: 's1', role: 'assistant' }, { tools: [{ id: 'c1' }, { id: 'c2' }] });
const result = (id: string, callId: string, content = `result ${callId}`) => ({
  content,
  id,
  parentId: 's1',
  role: 'tool',
  tool_call_id: callId,
});

describe('mergePersistedMessages', () => {
  const run = { assistantMessageId: 's1', operationId: 'op' };
  const merge = (current: any[], rows: any[]) => mergePersistedMessages(current, rows, run);
  const steer = {
    content: 'also do this',
    id: 'steer',
    metadata: { steer: true, steerOperationId: 'op' },
    role: 'user',
  };

  it('adds the results of the run and keeps everything else untouched', () => {
    const current = [q1, a1, prompt, step];
    const merged = merge(current, [
      stored(q1),
      stored(a1),
      storedStep,
      result('t1', 'c1'),
      result('t2', 'c2'),
    ]);

    expect(merged).toEqual([q1, a1, prompt, step, result('t1', 'c1'), result('t2', 'c2')]);
    expect(merged[3]).toBe(step);
    expect(current).toHaveLength(4);
  });

  it('takes over a result that was rewritten after the run stored it', () => {
    expect(
      merge(
        [prompt, step, result('t1', 'c1', 'started'), result('t2', 'c2')],
        [storedStep, result('t1', 'c1', 'finished'), result('t2', 'c2')],
      ),
    ).toEqual([prompt, step, result('t1', 'c1', 'finished'), result('t2', 'c2')]);
  });

  it('adds a follow-up at the position it was stored', () => {
    const next = { content: 'ok', id: 's2', role: 'assistant' };

    expect(
      merge(
        [q1, prompt, step, result('t1', 'c1'), next],
        [stored(q1), storedStep, result('t1', 'c1'), result('t2', 'c2'), steer, stored(next)],
      ),
    ).toEqual([q1, prompt, step, result('t1', 'c1'), result('t2', 'c2'), steer, next]);
  });

  it('adds a follow-up that joins before the first answer', () => {
    const placeholder = { content: '...', id: 's1', role: 'assistant' };

    expect(merge([q1, a1, prompt], [stored(q1), stored(a1), placeholder, steer])).toEqual([
      q1,
      a1,
      prompt,
      steer,
    ]);
    expect(merge([prompt], [placeholder, steer])).toEqual([prompt, steer]);
  });

  it("leaves out other runs' answers and history the run did not start from", () => {
    const skipped = { content: 'older', id: 'q0', role: 'user' };
    const other = { content: 'B', id: 'b1', role: 'assistant', tools: [{ id: 'other' }] };

    expect(
      merge(
        [q1, prompt, step],
        [skipped, stored(q1), storedStep, other, result('t9', 'other'), result('t1', 'c1')],
      ),
    ).toEqual([q1, prompt, step, result('t1', 'c1')]);
  });

  it("leaves out another run's result when both calls have the same id", () => {
    // The provider supplies the id, so parallel runs can use the same one.
    const other = { content: 'B', id: 'b1', role: 'assistant', tools: [{ id: 'c1' }] };
    const otherResult = { ...result('t9', 'c1', 'for B'), parentId: 'b1' };

    expect(
      merge([q1, prompt, step], [stored(q1), storedStep, other, otherResult, result('t1', 'c1')]),
    ).toEqual([q1, prompt, step, result('t1', 'c1')]);
  });

  it('leaves out messages other people or turns wrote meanwhile', () => {
    const current = [q1, prompt, step];
    const write = (metadata?: Record<string, unknown>) => ({
      content: 'not for this run',
      id: 'new',
      metadata,
      parentId: 's1',
      role: 'user',
    });

    // A new turn, a message that joined another run, and one sent now.
    for (const metadata of [
      undefined,
      { steer: true, steerOperationId: 'op-2' },
      { steer: true, steerOperationId: null },
    ])
      expect(merge(current, [stored(q1), storedStep, write(metadata)])).toEqual(current);

    // Steered in before the operation was recorded: known by the answer it follows.
    const legacy = write({ steer: true });
    expect(merge(current, [stored(q1), storedStep, legacy])).toEqual([...current, legacy]);
  });
});

describe('applyCompressionToMessages', () => {
  const summary = { content: 'summary', id: 'g1', role: 'compressedGroup' };
  const first = result('t1', 'c1');
  const next = { content: 'ok', id: 's2', role: 'assistant' };
  const apply = (
    current: any[],
    compressed: any[],
    messageIds: string[],
    {
      stored: storedGroupIds = {},
      ...group
    }: { messageGroupId?: string; sourceGroupIds?: string[]; stored?: Record<string, string> } = {},
  ) =>
    applyCompressionToMessages(
      current,
      compressed,
      { messageGroupId: 'g1', messageIds, ...group },
      new Map(Object.entries(storedGroupIds)),
    );

  it('puts the summary where the compressed messages were and keeps the prompt in place', () => {
    // The stored list has no place for the prompt; compression appended it.
    expect(
      apply(
        [q1, a1, prompt, step, first, next],
        [summary, storedStep, first, stored(next), prompt],
        ['q1', 'a1'],
      ),
    ).toEqual([summary, prompt, step, first, next]);
  });

  it('keeps history newer than the summary before the prompt', () => {
    expect(apply([q1, a1, prompt, step], [summary, stored(a1), storedStep], ['q1'])).toEqual([
      summary,
      a1,
      prompt,
      step,
    ]);
  });

  it('keeps the prompt first when only steps of the run were compressed', () => {
    expect(
      apply([prompt, step, first, next], [summary, stored(next), prompt], ['s1', 't1']),
    ).toEqual([prompt, summary, next]);
  });

  it('replaces an earlier summary', () => {
    const newer = { content: 'newer', id: 'g2', role: 'compressedGroup' };
    const group = { messageGroupId: 'g2', sourceGroupIds: ['g1'] };
    expect(
      apply([summary, prompt, step, first, next], [newer, stored(next)], ['s1', 't1'], group),
    ).toEqual([newer, prompt, next]);
  });

  it('replaces an earlier summary that another run merged into its own', () => {
    const earlier = { ...summary, id: 'g0', lastMessageId: 'q1' };
    const merged = { ...summary, id: 'g9', lastMessageId: 'a1' };
    expect(
      apply([earlier, a1, prompt, step, first, next], [merged, summary, next], ['s1', 't1'], {
        stored: { a1: 'g9', q1: 'g9', s1: 'g1', t1: 'g1' },
      }),
    ).toEqual([merged, prompt, summary, next]);
  });

  it("leaves out other runs' answers", () => {
    const other = { content: 'B', id: 'b1', role: 'assistant' };
    expect(apply([q1, prompt, step], [summary, storedStep, other, prompt], ['q1'])).toEqual([
      summary,
      prompt,
      step,
    ]);
  });

  it('keeps history that the returned list leaves out but no summary covers', () => {
    expect(apply([q1, a1, prompt, step], [summary, storedStep, prompt], ['q1'])).toEqual([
      summary,
      a1,
      prompt,
      step,
    ]);
  });

  it('takes over the summary of another run only for history it covers', () => {
    // Folded for display, a summary does not name every message it covers.
    const shared = { ...summary, compressedMessages: [], id: 'g0' };
    const unrelated = { ...summary, compressedMessages: [], id: 'g9' };

    expect(
      apply([q1, a1, prompt, step, first, next], [shared, unrelated, summary, next], ['s1', 't1'], {
        stored: { a1: 'g0', b1: 'g9', q1: 'g0', s1: 'g1', t1: 'g1' },
      }),
    ).toEqual([shared, prompt, summary, next]);
  });

  it("leaves out another run's summary of its own steps", () => {
    // The empty answer a member replying in parallel started with, held since the start.
    const placeholder = { content: '...', id: 'b1', role: 'assistant' };
    const theirs = { ...summary, id: 'g9' };
    expect(
      apply(
        [q1, placeholder, prompt, step, first, next],
        [q1, theirs, summary, next],
        ['s1', 't1'],
        {
          stored: { b1: 'g9', s1: 'g1', t1: 'g1' },
        },
      ),
    ).toEqual([q1, placeholder, prompt, summary, next]);
  });
});
