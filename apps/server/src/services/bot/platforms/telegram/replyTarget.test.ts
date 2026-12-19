// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  isTelegramDirectReplyToBot,
  isTelegramForumTopicRootAnchor,
  readTelegramReplyAuthor,
} from './replyTarget';

describe('telegram replyTarget', () => {
  describe('isTelegramForumTopicRootAnchor', () => {
    it('detects forum_topic_created service messages', () => {
      const reply = { forum_topic_created: { name: 'Bug Triage' }, message_id: 42 };
      expect(isTelegramForumTopicRootAnchor({ reply_to_message: reply }, reply)).toBe(true);
    });

    it('detects topic root replies where reply message_id matches message_thread_id', () => {
      const reply = { from: { id: 999, is_bot: true }, message_id: 42 };
      expect(
        isTelegramForumTopicRootAnchor(
          { is_topic_message: true, message_thread_id: 42, reply_to_message: reply },
          reply,
        ),
      ).toBe(true);
    });

    it('returns false for real replies inside a forum topic', () => {
      const reply = { from: { id: 999, is_bot: true }, message_id: 100 };
      expect(
        isTelegramForumTopicRootAnchor(
          { is_topic_message: true, message_thread_id: 42, reply_to_message: reply },
          reply,
        ),
      ).toBe(false);
    });
  });

  describe('readTelegramReplyAuthor', () => {
    it('extracts full name and numeric id from reply_to_message.from', () => {
      expect(
        readTelegramReplyAuthor({
          reply_to_message: {
            from: { first_name: 'AIRI', id: 999, last_name: 'Assistant', username: 'airi_bot' },
            message_id: 10,
          },
        }),
      ).toEqual({ authorId: '999', authorName: 'AIRI Assistant' });
    });

    it('falls back to username when first/last name are absent', () => {
      expect(
        readTelegramReplyAuthor({
          reply_to_message: {
            from: { id: 42, username: 'alice' },
            message_id: 10,
          },
        }),
      ).toEqual({ authorId: '42', authorName: 'alice' });
    });

    it('extracts sender_chat id and title for channel-authored replies', () => {
      expect(
        readTelegramReplyAuthor({
          reply_to_message: {
            message_id: 10,
            sender_chat: { id: -100123, title: 'Release Updates', username: 'releases' },
          },
        }),
      ).toEqual({ authorId: '-100123', authorName: 'Release Updates' });
    });

    it('ignores automatic forum topic root anchors', () => {
      expect(
        readTelegramReplyAuthor({
          is_topic_message: true,
          message_thread_id: 42,
          reply_to_message: {
            forum_topic_created: { name: 'Topic' },
            from: { first_name: 'AIRI', id: 999, is_bot: true },
            message_id: 42,
          },
        }),
      ).toBeUndefined();
    });
  });

  describe('isTelegramDirectReplyToBot', () => {
    it('returns true when a human replies directly to the bot message without @mention', () => {
      expect(
        isTelegramDirectReplyToBot(
          {
            from: { id: 7, is_bot: false },
            reply_to_message: { from: { id: 999, is_bot: true }, message_id: 10 },
          },
          '用中文',
          '999',
          'mybot',
        ),
      ).toBe(true);
    });

    it('returns true for media-only replies with empty text', () => {
      expect(
        isTelegramDirectReplyToBot(
          {
            from: { id: 7, is_bot: false },
            reply_to_message: { from: { id: 999, is_bot: true }, message_id: 10 },
          },
          '',
          '999',
          'mybot',
        ),
      ).toBe(true);
    });

    it('returns false for replies to another user', () => {
      expect(
        isTelegramDirectReplyToBot(
          {
            from: { id: 7, is_bot: false },
            reply_to_message: { from: { id: 8, is_bot: false }, message_id: 10 },
          },
          '用中文',
          '999',
          'mybot',
        ),
      ).toBe(false);
    });

    it('returns false for self-replies authored by the bot', () => {
      expect(
        isTelegramDirectReplyToBot(
          {
            from: { id: 999, is_bot: true },
            reply_to_message: { from: { id: 999, is_bot: true }, message_id: 10 },
          },
          'echo',
          '999',
          'mybot',
        ),
      ).toBe(false);
    });

    it('returns false for forum topic root anchors authored by the bot', () => {
      expect(
        isTelegramDirectReplyToBot(
          {
            from: { id: 7, is_bot: false },
            is_topic_message: true,
            message_thread_id: 42,
            reply_to_message: {
              forum_topic_created: { name: 'Topic' },
              from: { id: 999, is_bot: true },
              message_id: 42,
            },
          },
          'just chatting in topic',
          '999',
          'mybot',
        ),
      ).toBe(false);
    });

    it('returns false when replying with a bot_command targeted at another bot', () => {
      expect(
        isTelegramDirectReplyToBot(
          {
            entities: [{ length: 16, offset: 0, type: 'bot_command' }],
            from: { id: 7, is_bot: false },
            reply_to_message: { from: { id: 999, is_bot: true }, message_id: 10 },
          },
          '/status@otherbot',
          '999',
          'mybot',
        ),
      ).toBe(false);
    });

    it('returns true when replying with a bare slash command or one targeting this bot', () => {
      expect(
        isTelegramDirectReplyToBot(
          {
            entities: [{ length: 4, offset: 0, type: 'bot_command' }],
            from: { id: 7, is_bot: false },
            reply_to_message: { from: { id: 999, is_bot: true }, message_id: 10 },
          },
          '/new',
          '999',
          'mybot',
        ),
      ).toBe(true);
    });
  });
});
