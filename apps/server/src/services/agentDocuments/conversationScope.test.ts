import type { ChatTopicBotContext } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { canUsePrivateDocuments, resolveConversationDocumentScope } from './conversationScope';

const bot = (overrides: Partial<ChatTopicBotContext> = {}): ChatTopicBotContext => ({
  applicationId: 'app',
  isOwner: false,
  platform: 'feishu',
  platformThreadId: 'thread',
  senderExternalUserId: 'sender',
  ...overrides,
});

describe('canUsePrivateDocuments', () => {
  it.each([
    ['LobeHub itself', undefined, true],
    ['the owner in a direct message', bot({ isDirectMessage: true, isOwner: true }), true],
    ['the owner in a group', bot({ isOwner: true }), false],
    ['someone else in a direct message', bot({ isDirectMessage: true }), false],
    ['someone else in a group', bot(), false],
    ['a platform without groups', bot({ platform: 'wechat' }), true],
  ])('%s', (_, context, expected) => {
    expect(canUsePrivateDocuments(context)).toBe(expected);
  });
});

describe('resolveConversationDocumentScope', () => {
  it('leaves private documents out of a shared conversation', () => {
    expect(resolveConversationDocumentScope({})).toEqual({ type: 'ordinary' });
    expect(resolveConversationDocumentScope({ botContext: bot({ isOwner: true }) })).toEqual({
      excludePrivate: true,
      type: 'ordinary',
    });
  });

  it('keeps a share visitor in the documents of the share', () => {
    expect(
      resolveConversationDocumentScope({
        agentShareVisitor: { shareId: 'share', visitorUserId: 'visitor' },
        topicId: 'topic',
      }),
    ).toEqual({ shareId: 'share', topicId: 'topic', type: 'agentShare', visitorUserId: 'visitor' });
  });
});
