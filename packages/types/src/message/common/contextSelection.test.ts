import { describe, expect, it } from 'vitest';

import { ContextSelectionSchema } from './contextSelection';

describe('ContextSelectionSchema', () => {
  it('accepts a reply to a conversation message', () => {
    const parsed = ContextSelectionSchema.safeParse({
      content: 'CoinDesk 的原话是转到了 modern SegWit addresses',
      id: 'reply-1',
      messageId: 'msg_abc',
      senderName: 'Sienna',
      source: 'message',
      surrounding: '先纠正一个说法。CoinDesk 的原话是转到了 modern SegWit addresses，这属于误读。',
    });

    expect(parsed.success).toBe(true);
  });

  it('rejects a reply without the message it points at', () => {
    const parsed = ContextSelectionSchema.safeParse({
      content: 'quoted',
      id: 'reply-1',
      senderName: 'Sienna',
      source: 'message',
    });

    expect(parsed.success).toBe(false);
  });
});
