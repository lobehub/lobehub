// @vitest-environment node
import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { extractMessageSenderMetadata } from './messageSenderMetadata';

describe('extractMessageSenderMetadata', () => {
  it('returns null for missing or non-object metadata and when no sender fields exist', () => {
    expect(extractMessageSenderMetadata(null)).toBeNull();
    expect(extractMessageSenderMetadata(undefined)).toBeNull();
    expect(extractMessageSenderMetadata('invalid')).toBeNull();
    expect(extractMessageSenderMetadata([])).toBeNull();
    expect(extractMessageSenderMetadata({ usage: { totalTokens: 42 } })).toBeNull();
    expect(extractMessageSenderMetadata({ trigger: '' })).toBeNull();
  });

  it('keeps only agentSender, botSender, and trigger while stripping heavy fields', () => {
    const agentSender = { agentId: 'agt_sender', avatar: '🤖', name: 'Helper' };
    const botSender = {
      avatar: 'https://example.com/bot-user.png',
      fullName: 'Alice',
      id: 'ou_123',
      platform: 'feishu',
    };

    expect(
      extractMessageSenderMetadata({
        agentSender,
        botSender,
        contextReplay: { huge: true },
        contextSelections: [{ id: 'sel_1' }],
        trigger: RequestTrigger.Bot,
        usage: { totalCost: 1.5, totalTokens: 1000 },
      }),
    ).toEqual({
      agentSender,
      botSender,
      trigger: RequestTrigger.Bot,
    });
  });
});
