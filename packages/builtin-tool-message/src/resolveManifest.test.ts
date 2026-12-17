import { describe, expect, it } from 'vitest';

import { MessageManifest } from './manifest';
import { resolveMessageManifest } from './resolveManifest';
import { MessageApiName } from './types';

const apiNames = (manifest: { api: { name: string }[] }) => manifest.api.map((a) => a.name);

describe('resolveMessageManifest', () => {
  it('returns the full static manifest when no botPlatform context is set', () => {
    expect(resolveMessageManifest({})).toBe(MessageManifest);
    expect(resolveMessageManifest({ botPlatform: { id: 'discord' } })).toBe(MessageManifest);
  });

  it('returns the full static manifest when the unsupported list is empty', () => {
    expect(
      resolveMessageManifest({ botPlatform: { id: 'discord', unsupportedMessageApis: [] } }),
    ).toBe(MessageManifest);
  });

  it('returns the full static manifest when unsupported APIs are not in the manifest', () => {
    const result = resolveMessageManifest({
      botPlatform: { id: 'x', unsupportedMessageApis: ['not-a-real-api'] },
    });
    expect(result).toBe(MessageManifest);
  });

  it('drops unsupported APIs from the tool list (WeChat readMessages case)', () => {
    const result = resolveMessageManifest({
      botPlatform: {
        id: 'wechat',
        unsupportedMessageApis: [MessageApiName.readMessages, MessageApiName.editMessage],
      },
    })!;

    const names = apiNames(result);
    expect(names).not.toContain(MessageApiName.readMessages);
    expect(names).not.toContain(MessageApiName.editMessage);
    // exactly two APIs removed; everything else (e.g. sendMessage) stays
    expect(names).toContain(MessageApiName.sendMessage);
    expect(names).toHaveLength(MessageManifest.api.length - 2);
  });

  it('renders systemRole from the offered APIs, never naming a removed one', () => {
    const result = resolveMessageManifest({
      botPlatform: { id: 'wechat', unsupportedMessageApis: [MessageApiName.readMessages] },
    })!;

    expect(result.systemRole).toContain('platform_unavailable_apis');
    expect(result.systemRole).not.toContain(MessageApiName.readMessages);
    // offered APIs stay documented
    expect(result.systemRole).toContain(MessageApiName.sendMessage);
    expect(result.systemRole).toContain(MessageApiName.searchMessages);
  });

  it('drops every removed API from the role for a send-only platform (WeChat)', () => {
    // Mirrors PLATFORM_UNSUPPORTED_MESSAGE_APIS.wechat: every channel API but sendMessage.
    const unsupported = [
      MessageApiName.createPoll,
      MessageApiName.createThread,
      MessageApiName.deleteMessage,
      MessageApiName.editMessage,
      MessageApiName.getChannelInfo,
      MessageApiName.getMemberInfo,
      MessageApiName.getReactions,
      MessageApiName.listChannels,
      MessageApiName.listPins,
      MessageApiName.listThreads,
      MessageApiName.pinMessage,
      MessageApiName.reactToMessage,
      MessageApiName.readDocument,
      MessageApiName.readMessages,
      MessageApiName.replyToThread,
      MessageApiName.searchMessages,
      MessageApiName.sendDirectMessage,
      MessageApiName.unpinMessage,
    ];
    const result = resolveMessageManifest({
      botPlatform: { id: 'wechat', unsupportedMessageApis: unsupported },
    })!;

    for (const api of unsupported)
      expect(result.systemRole).not.toMatch(new RegExp(`\\b${api}\\b`));
    expect(result.systemRole).toContain(MessageApiName.sendMessage);
  });

  it('does not mutate the original static manifest', () => {
    const before = MessageManifest.api.length;
    resolveMessageManifest({
      botPlatform: { id: 'wechat', unsupportedMessageApis: [MessageApiName.readMessages] },
    });
    expect(MessageManifest.api).toHaveLength(before);
  });
});
