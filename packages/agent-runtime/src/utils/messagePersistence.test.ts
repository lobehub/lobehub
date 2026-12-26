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
  it('adds the results of the run and keeps everything else untouched', () => {
    const current = [q1, a1, prompt, step];
    const merged = mergePersistedMessages(current, [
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
      mergePersistedMessages(
        [prompt, step, result('t1', 'c1', 'started'), result('t2', 'c2')],
        [storedStep, result('t1', 'c1', 'finished'), result('t2', 'c2')],
      ),
    ).toEqual([prompt, step, result('t1', 'c1', 'finished'), result('t2', 'c2')]);
  });

  it('adds a follow-up at the position it was stored', () => {
    const steer = { content: 'also do this', id: 'steer', role: 'user' };
    const next = { content: 'ok', id: 's2', role: 'assistant' };

    expect(
      mergePersistedMessages(
        [q1, prompt, step, result('t1', 'c1'), next],
        [stored(q1), storedStep, result('t1', 'c1'), result('t2', 'c2'), steer, stored(next)],
      ),
    ).toEqual([q1, prompt, step, result('t1', 'c1'), result('t2', 'c2'), steer, next]);
  });

  it('adds a follow-up that joins before the first answer', () => {
    const steer = { content: 'also do this', id: 'steer', role: 'user' };
    const placeholder = { content: '...', id: 's1', role: 'assistant' };

    expect(
      mergePersistedMessages([q1, a1, prompt], [stored(q1), stored(a1), placeholder, steer]),
    ).toEqual([q1, a1, prompt, steer]);
    expect(mergePersistedMessages([prompt], [placeholder, steer])).toEqual([prompt, steer]);
  });

  it("leaves out other runs' answers and history the run did not start from", () => {
    const skipped = { content: 'older', id: 'q0', role: 'user' };
    const other = { content: 'B', id: 'b1', role: 'assistant', tools: [{ id: 'other' }] };

    expect(
      mergePersistedMessages(
        [q1, prompt, step],
        [skipped, stored(q1), storedStep, other, result('t9', 'other'), result('t1', 'c1')],
      ),
    ).toEqual([q1, prompt, step, result('t1', 'c1')]);
  });
});

describe('applyCompressionToMessages', () => {
  const summary = { content: 'summary', id: 'g1', role: 'compressedGroup' };
  const first = result('t1', 'c1');
  const next = { content: 'ok', id: 's2', role: 'assistant' };

  it('puts the summary where the compressed messages were and keeps the prompt in place', () => {
    // The stored list has no place for the prompt; compression appended it.
    expect(
      applyCompressionToMessages(
        [q1, a1, prompt, step, first, next],
        [summary, storedStep, first, stored(next), prompt],
      ),
    ).toEqual([summary, prompt, step, first, next]);
  });

  it('keeps history newer than the summary before the prompt', () => {
    expect(
      applyCompressionToMessages([q1, a1, prompt, step], [summary, stored(a1), storedStep]),
    ).toEqual([summary, a1, prompt, step]);
  });

  it('keeps the prompt first when only steps of the run were compressed', () => {
    expect(
      applyCompressionToMessages([prompt, step, first, next], [summary, stored(next), prompt]),
    ).toEqual([prompt, summary, next]);
  });

  it('replaces an earlier summary', () => {
    const newer = { content: 'newer', id: 'g2', role: 'compressedGroup' };
    expect(
      applyCompressionToMessages([summary, prompt, step, first, next], [newer, stored(next)]),
    ).toEqual([newer, prompt, next]);
  });

  it("leaves out other runs' answers", () => {
    const other = { content: 'B', id: 'b1', role: 'assistant' };
    expect(
      applyCompressionToMessages([q1, prompt, step], [summary, storedStep, other, prompt]),
    ).toEqual([summary, prompt, step]);
  });
});
