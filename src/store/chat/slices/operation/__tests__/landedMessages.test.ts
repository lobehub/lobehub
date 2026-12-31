import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { findUnwritten } from '../landedMessages';
import type { QueuedMessage } from '../types';

const queued = (
  id: string,
  content: string,
  extra: Partial<QueuedMessage> = {},
): QueuedMessage => ({
  content,
  createdAt: 100,
  id,
  interruptMode: 'soft',
  queuedAfterMessageId: 'a1',
  ...extra,
});
const message = (id: string, role: string, content: string, createdAt = 1) =>
  ({ content, createdAt, id, role }) as UIChatMessage;
const ids = (list: QueuedMessage[]) => list.map((item) => item.id);

describe('findUnwritten', () => {
  it('finds a message by its text, only after what the conversation ended with', () => {
    const before = [message('u0', 'user', 'continue'), message('a1', 'assistant', 'working')];
    const item = queued('q1', 'continue');

    expect(ids(findUnwritten([item], before))).toEqual(['q1']);
    // The server's clock can be behind: its position tells, not its time.
    expect(findUnwritten([item], [...before, message('u1', 'user', 'continue')])).toEqual([]);
  });

  it('finds several written as one message', () => {
    const written = [message('a1', 'assistant', ''), message('u1', 'user', 'first\n\nsecond')];

    expect(
      ids(
        findUnwritten(
          [queued('q1', 'first'), queued('q2', 'second'), queued('q3', 'third')],
          written,
        ),
      ),
    ).toEqual(['q3']);
  });

  it('takes one written message for one queued message only', () => {
    const written = [message('a1', 'assistant', ''), message('u1', 'user', 'continue')];

    expect(
      ids(findUnwritten([queued('q1', 'continue'), queued('q2', 'continue')], written)),
    ).toEqual(['q2']);
  });

  // The local transport writes a follow-up under its queue id. The next one
  // with the same text, sent after the same message, is still on its way.
  it('keeps a message written under one follow-up’s id from standing for another', () => {
    const written = [message('a1', 'assistant', ''), message('q1', 'user', 'continue')];
    const [first, second] = [queued('q1', 'continue'), queued('q2', 'continue')];

    expect(ids(findUnwritten([first, second], written))).toEqual(['q2']);
    expect(ids(findUnwritten([second, first], written))).toEqual(['q2']);
  });

  it('does not take part of a sentence for the message', () => {
    const written = [message('a1', 'assistant', ''), message('u1', 'user', 'continue please')];

    expect(ids(findUnwritten([queued('q1', 'continue')], written))).toEqual(['q1']);
  });

  it('goes by time without an anchor (restored after a reload)', () => {
    const item = queued('q1', 'continue', { queuedAfterMessageId: undefined });

    expect(ids(findUnwritten([item], [message('u0', 'user', 'continue', 50)]))).toEqual(['q1']);
    expect(findUnwritten([item], [message('u1', 'user', 'continue', 150)])).toEqual([]);
  });
});
