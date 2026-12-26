import { createMediaFileRef } from '@lobechat/const/mediaRef';
import { describe, expect, it } from 'vitest';

import { buildImageRefCandidates, matchImageRef, resolveCurrentUserMessageId } from './imageRef';

describe('image refs', () => {
  const messages = [
    {
      id: 'msg_user_1',
      imageList: [
        { alt: 'first', id: 'file_1', url: 'https://example.com/1.png' },
        { alt: 'second', id: 'file_2', url: 'https://example.com/2.png' },
      ],
      role: 'user',
    },
    { id: 'msg_assistant', role: 'assistant' },
    {
      id: 'msg_user_2',
      imageList: [{ alt: 'third', id: 'file_3', url: 'https://example.com/3.png' }],
      role: 'user',
    },
  ];

  it('builds stable message refs and local shorthand refs per image', () => {
    expect(buildImageRefCandidates(messages)).toMatchObject([
      {
        index: 0,
        localRef: 'image_1',
        messageId: 'msg_user_1',
        ref: createMediaFileRef({ index: 0, messageId: 'msg_user_1', type: 'image' }),
      },
      {
        index: 1,
        localRef: 'image_2',
        messageId: 'msg_user_1',
        ref: createMediaFileRef({ index: 1, messageId: 'msg_user_1', type: 'image' }),
      },
      {
        index: 0,
        localRef: 'image_1',
        messageId: 'msg_user_2',
        ref: createMediaFileRef({ index: 0, messageId: 'msg_user_2', type: 'image' }),
      },
    ]);
  });

  it('matches exact message-scoped refs without requiring the current message', () => {
    const candidate = matchImageRef({
      messages,
      ref: createMediaFileRef({ index: 1, messageId: 'msg_user_1', type: 'image' }),
    });

    expect(candidate?.item.id).toBe('file_2');
  });

  it('resolves image_N against the user message that triggered the tool call', () => {
    expect(resolveCurrentUserMessageId(messages, 'msg_assistant')).toBe('msg_user_1');
    expect(
      matchImageRef({
        currentMessageId: 'msg_user_1',
        messages,
        ref: 'image_2',
      })?.item.id,
    ).toBe('file_2');
  });

  it('falls back to the latest user message when the trigger is absent', () => {
    expect(resolveCurrentUserMessageId(messages, 'msg_missing')).toBe('msg_user_2');
    expect(matchImageRef({ messages, ref: 'image_1' })).toBeUndefined();
  });
});
