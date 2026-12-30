import type { ContextReplaySnapshot, UIChatMessage } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MessagesEngine } from './MessagesEngine';
import type { MessagesEngineParams } from './types';

const user = (id: string): UIChatMessage => ({ id, content: id, role: 'user' }) as UIChatMessage;
const process = (
  invocationId: string,
  messages = [user('u1')],
  overrides: Partial<MessagesEngineParams> = {},
) =>
  new MessagesEngine({
    contextReplay: { invocationId },
    messages,
    model: 'gpt-4',
    provider: 'openai',
    systemRole: 'Original persona',
    ...overrides,
  }).process();

afterEach(() => vi.useRealTimers());

describe('durable context replay', () => {
  it('returns a snapshot owned by the logical invocation', async () => {
    const result = await process('a1');
    expect(result.metadata.contextReplaySnapshot).toMatchObject({ invocationId: 'a1', version: 1 });
  });

  it('keeps the baseline on continuation and isolates a branch before that baseline', async () => {
    const first = await process('a1');
    const previous = {
      id: 'a1',
      content: 'answer',
      role: 'assistant',
      metadata: { contextReplay: first.metadata.contextReplaySnapshot },
    } as UIChatMessage;
    const continuation = await process('a2', [user('u1'), previous, user('u2')]);
    expect(continuation.messages[0]).toEqual(first.messages[0]);
    expect(continuation.metadata.contextReplaySnapshot?.system).toBeUndefined();
    const branch = await process('b1', [user('u1')], { systemRole: 'Independent baseline' });
    expect(JSON.stringify(branch.messages)).toContain('Independent baseline');
    expect(JSON.stringify(branch.messages)).not.toContain('Original persona');
  });

  it('renders each persisted send time the same on every later invocation', async () => {
    const stamped = (id: string, time: string) =>
      ({
        ...user(id),
        metadata: { sentAt: { time, timezone: 'Asia/Singapore' } },
      }) as UIChatMessage;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-25T15:59:00Z'));
    const first = await process('a1', [stamped('u1', '2026-11-25T23:59:00+08:00')]);
    const previous = {
      id: 'a1',
      content: 'answer',
      role: 'assistant',
      metadata: { contextReplay: first.metadata.contextReplaySnapshot },
    } as UIChatMessage;
    vi.setSystemTime(new Date('2026-11-26T08:00:00Z'));
    const next = await process('a2', [
      stamped('u1', '2026-11-25T23:59:00+08:00'),
      previous,
      stamped('u2', '2026-11-26T16:00:00+08:00'),
    ]);

    expect(next.messages.slice(0, first.messages.length)).toEqual(first.messages);
    expect(JSON.stringify(first.messages)).toContain(
      '<sent_at time=\\"2026-11-25T23:59:00+08:00\\" weekday=\\"Wednesday\\"',
    );
    expect(JSON.stringify(next.messages.slice(first.messages.length))).toContain(
      '2026-11-26T16:00:00+08:00',
    );
    // The wall clock no longer reaches the prompt: only the stamped times do.
    expect(JSON.stringify(next.messages)).not.toContain('Current date');
  });

  it('keeps replaying the date an earlier invocation recorded', async () => {
    const contextReplay: ContextReplaySnapshot = {
      changes: [
        {
          key: 'SystemDateProvider',
          messages: [
            { content: 'Current date: 2026-11-25 (UTC)', id: 'context:a1:0:0', role: 'user' },
          ],
          sourceIds: [],
        },
      ],
      invocationId: 'a1',
      sessionKey: 'openai:gpt-4:default:agent',
      sourceIds: [],
      system: [{ content: 'Original persona', role: 'system' }],
      version: 1,
    };
    const previous = {
      id: 'a1',
      content: 'answer',
      role: 'assistant',
      metadata: { contextReplay },
    } as UIChatMessage;
    const next = await process('a2', [user('u1'), previous, user('u2')]);

    expect(JSON.stringify(next.messages)).toContain(
      '<runtime_context source=\\"SystemDateProvider\\">\\nCurrent date: 2026-11-25 (UTC)',
    );
  });
});
