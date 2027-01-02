import { describe, expect, it, vi } from 'vitest';

import { buildBotSender, formatPrompt, formatReferencedMessage } from '../formatPrompt';
import { SOURCE_MESSAGES_FIELD } from '../mergeMessages';

describe('formatReferencedMessage', () => {
  it('should return undefined when raw is undefined', () => {
    expect(formatReferencedMessage(undefined)).toBeUndefined();
  });

  it('should return undefined when referenced_message is missing', () => {
    expect(formatReferencedMessage({})).toBeUndefined();
  });

  it('should return undefined when referenced_message has empty content', () => {
    expect(
      formatReferencedMessage({
        referenced_message: { author: { username: 'someone' }, content: '' },
      }),
    ).toBeUndefined();
  });

  it('should return undefined when referenced_message content is undefined', () => {
    expect(
      formatReferencedMessage({
        referenced_message: { author: { username: 'someone' } },
      }),
    ).toBeUndefined();
  });

  it('should format with global_name as sender', () => {
    expect(
      formatReferencedMessage({
        referenced_message: {
          author: { global_name: 'Alice', username: 'alice123' },
          content: 'original message',
        },
      }),
    ).toBe('<referenced_message sender="Alice">original message</referenced_message>');
  });

  it('should fall back to username when global_name is missing', () => {
    expect(
      formatReferencedMessage({
        referenced_message: {
          author: { username: 'bob456' },
          content: 'some content',
        },
      }),
    ).toBe('<referenced_message sender="bob456">some content</referenced_message>');
  });

  it('should use "unknown" when author is missing', () => {
    expect(
      formatReferencedMessage({
        referenced_message: { content: 'orphan message' },
      }),
    ).toBe('<referenced_message sender="unknown">orphan message</referenced_message>');
  });

  it('should preserve multi-line content', () => {
    expect(
      formatReferencedMessage({
        referenced_message: {
          author: { global_name: 'Charlie' },
          content: 'line one\nline two\nline three',
        },
      }),
    ).toBe(
      '<referenced_message sender="Charlie">line one\nline two\nline three</referenced_message>',
    );
  });
});

describe('formatPrompt', () => {
  const baseMessage = {
    author: { fullName: 'Test User', userId: '111', userName: 'testuser' },
    text: 'hello world',
  };

  const discordSanitize = (text: string) => text.replaceAll(/<@!?bot123>\s*/g, '').trim();

  it('includes a quote carried by an earlier source of a merged turn', () => {
    const quotedEarlier = {
      ...baseMessage,
      raw: { referenced_message: { author: { username: 'Alice' }, content: 'q.pdf' } },
      text: 'see this',
    };
    const last = { ...baseMessage, raw: {}, text: '@bot file it' };
    const merged = {
      ...last,
      [SOURCE_MESSAGES_FIELD]: [quotedEarlier, last],
      text: 'see this\n@bot file it',
    };

    expect(formatPrompt(merged)).toContain(
      '<referenced_message sender="Alice">q.pdf</referenced_message>',
    );
  });

  it('lists a quote shared by several merged sources only once', () => {
    const raw = { referenced_message: { author: { username: 'Alice' }, content: 'same' } };
    const first = { ...baseMessage, raw, text: 'a' };
    const second = { ...baseMessage, raw, text: 'b' };
    const merged = { ...second, [SOURCE_MESSAGES_FIELD]: [first, second], text: 'a\nb' };

    expect(formatPrompt(merged).match(/<referenced_message/g)).toHaveLength(1);
  });

  it('should format basic message with speaker tag', () => {
    const result = formatPrompt(baseMessage);

    expect(result).toContain('hello world');
    expect(result).toContain('<speaker');
    expect(result).toContain('id="111"');
    expect(result).toContain('username="testuser"');
  });

  it('should strip bot @mention from text', () => {
    const msg = { ...baseMessage, text: '<@bot123> hello world' };
    const result = formatPrompt(msg, { sanitizeUserInput: discordSanitize });

    expect(result).toContain('hello world');
    expect(result).not.toContain('<@bot123>');
  });

  it('should strip bot @mention with ! format', () => {
    const msg = { ...baseMessage, text: '<@!bot123> hello world' };
    const result = formatPrompt(msg, { sanitizeUserInput: discordSanitize });

    expect(result).toContain('hello world');
    expect(result).not.toContain('<@!bot123>');
  });

  it('should pass the message to sanitizeUserInput so platforms can resolve mentions', () => {
    const msg = { ...baseMessage, raw: { mentions: [] }, text: '<@bot123> hi <@other>' };
    const sanitize = vi.fn((text: string) => text.replace('<@other>', '@Other'));
    const result = formatPrompt(msg, { sanitizeUserInput: sanitize });

    expect(sanitize).toHaveBeenCalledWith('<@bot123> hi <@other>', msg);
    expect(result).toContain('hi @Other');
  });

  it('should resolve mentions inside the referenced message without stripping them', () => {
    const msg = {
      ...baseMessage,
      raw: {
        referenced_message: {
          author: { global_name: 'Bob', username: 'bob' },
          content: '<@bot123> can <@other> do this?',
        },
      },
      text: '<@bot123> yes',
    };
    const resolveMentions = vi.fn((text: string) =>
      text.replace('<@bot123>', '@Bot').replace('<@other>', '@Other'),
    );
    const result = formatPrompt(msg, { resolveMentions, sanitizeUserInput: discordSanitize });

    expect(resolveMentions).toHaveBeenCalledWith('<@bot123> can <@other> do this?', msg);
    expect(result).toContain(
      '<referenced_message sender="Bob">@Bot can @Other do this?</referenced_message>',
    );
    expect(result).toContain('yes');
    expect(result).not.toContain('<@bot123> yes');
  });

  it('should not strip mentions when no sanitizeUserInput provided', () => {
    const msg = { ...baseMessage, text: '<@bot123> hello world' };
    const result = formatPrompt(msg);

    expect(result).toContain('<@bot123>');
  });

  it('should prepend referenced message before user text', () => {
    const msg = {
      ...baseMessage,
      raw: {
        referenced_message: {
          author: { global_name: 'Alice', username: 'alice' },
          content: 'what about this feature?',
        },
      },
      text: 'I agree with this',
    };
    const result = formatPrompt(msg);

    expect(result).toContain(
      '<referenced_message sender="Alice">what about this feature?</referenced_message>',
    );
    expect(result).toContain('I agree with this');

    // Referenced message should appear before the user's text
    const refIndex = result.indexOf('<referenced_message');
    const textIndex = result.indexOf('I agree with this');
    expect(refIndex).toBeLessThan(textIndex);
  });

  it('should not include referenced_message tag when no reference exists', () => {
    const msg = { ...baseMessage, raw: {} };
    const result = formatPrompt(msg);

    expect(result).not.toContain('<referenced_message');
    expect(result).toContain('hello world');
  });

  it('should use global_name for speaker nickname from raw author', () => {
    const msg = {
      author: { fullName: 'Fallback Name', userId: '222', userName: 'user2' },
      raw: { author: { avatar: 'abc', global_name: 'Display Name' } },
      text: 'test',
    };
    const result = formatPrompt(msg);

    expect(result).toContain('nickname="Display Name"');
  });

  it('should handle both @mention stripping and referenced message together', () => {
    const sanitize = (text: string) => text.replaceAll(/<@!?bot999>\s*/g, '').trim();

    const msg = {
      ...baseMessage,
      raw: {
        referenced_message: {
          author: { global_name: 'Bob', username: 'bob' },
          content: 'can we do this?',
        },
      },
      text: '<@bot999> yes we can',
    };
    const result = formatPrompt(msg, { sanitizeUserInput: sanitize });

    expect(result).not.toContain('<@bot999>');
    expect(result).toContain('yes we can');
    expect(result).toContain(
      '<referenced_message sender="Bob">can we do this?</referenced_message>',
    );
  });

  it('should fall back fullName as nickname when raw author is absent', () => {
    const result = formatPrompt(baseMessage);

    expect(result).toContain('nickname="Test User"');
  });

  it('should prepend Telegram reply_to_message as referenced_message', () => {
    const msg = {
      ...baseMessage,
      raw: {
        reply_to_message: {
          from: { first_name: 'Dana', username: 'dana' },
          text: 'please translate this',
        },
      },
      text: '@bot 翻译',
    };
    const result = formatPrompt(msg);

    expect(result).toContain(
      '<referenced_message sender="Dana">please translate this</referenced_message>',
    );
    expect(result).toContain('@bot 翻译');
  });

  it('should use Telegram reply_to_message caption when text is empty', () => {
    expect(
      formatReferencedMessage({
        reply_to_message: { caption: 'photo caption', from: { username: 'eve' } },
      }),
    ).toBe('<referenced_message sender="eve">photo caption</referenced_message>');
  });

  it('should include both the full Telegram reply and the selected quote', () => {
    expect(
      formatReferencedMessage({
        quote: { text: 'selected fragment' },
        reply_to_message: {
          from: { first_name: 'Dana' },
          text: 'full original message',
        },
      }),
    ).toBe(
      '<referenced_message sender="Dana"><full_message>full original message</full_message>\n<selected_quote>selected fragment</selected_quote></referenced_message>',
    );
  });

  it('should preserve a selected Telegram quote when reply_to_message is omitted', () => {
    expect(formatReferencedMessage({ quote: { text: 'selected fragment' } })).toBe(
      '<referenced_message sender="unknown"><selected_quote>selected fragment</selected_quote></referenced_message>',
    );
  });

  it('should extract Telegram reply_to_message.rich_message content', () => {
    const msg = {
      ...baseMessage,
      raw: {
        reply_to_message: {
          from: { first_name: 'OpsBot', username: 'ops_bot' },
          rich_message: {
            blocks: [
              { size: 2, text: 'Daily Reply Metrics', type: 'heading' },
              {
                text: ['Success rate dropped to ', { text: '61.2%', type: 'bold' }],
                type: 'paragraph',
              },
            ],
          },
        },
      },
      text: '@bot why is reply success rate low?',
    };

    const result = formatPrompt(msg);

    expect(result).toContain(
      '<referenced_message sender="OpsBot">Daily Reply Metrics\n\nSuccess rate dropped to 61.2%</referenced_message>',
    );
  });

  it('should fall back to Chat SDK parsed replyTo.text when raw reply lacks text/caption', () => {
    const msg = {
      ...baseMessage,
      raw: {
        reply_to_message: {
          from: { first_name: 'OpsBot' },
        },
      },
      replyTo: {
        author: { fullName: 'OpsBot' },
        text: 'Parsed rich summary from adapter',
      },
      text: '@bot explain this',
    };

    expect(formatPrompt(msg)).toContain(
      '<referenced_message sender="OpsBot">Parsed rich summary from adapter</referenced_message>',
    );
  });

  it('should extract Telegram poll and checklist replies', () => {
    expect(
      formatReferencedMessage({
        reply_to_message: {
          from: { first_name: 'Dana' },
          poll: {
            options: [{ text: 'Ship now' }, { text: 'Wait for QA' }],
            question: 'Release today?',
          },
        },
      }),
    ).toBe(
      '<referenced_message sender="Dana">[Poll] Release today?\n- Ship now\n- Wait for QA</referenced_message>',
    );

    expect(
      formatReferencedMessage({
        reply_to_message: {
          checklist: {
            tasks: [{ completion_date: 1_700_000_000, text: 'Run checks' }, { text: 'Open PR' }],
            title: 'Release steps',
          },
          from: { first_name: 'Dana' },
        },
      }),
    ).toBe(
      '<referenced_message sender="Dana">[Checklist] Release steps\n- [x] Run checks\n- [ ] Open PR</referenced_message>',
    );
  });

  it('should not silently drop a Telegram reply when text cannot be extracted', () => {
    expect(
      formatReferencedMessage({
        reply_to_message: {
          from: { first_name: 'OpsBot' },
          rich_message: { blocks: [{ type: 'divider' }] },
        },
      }),
    ).toBe(
      '<referenced_message sender="OpsBot">[Replied rich message — original text could not be extracted]</referenced_message>',
    );

    expect(
      formatReferencedMessage({
        reply_to_message: {
          document: { file_name: 'metrics.csv' },
          from: { first_name: 'Alice' },
        },
      }),
    ).toBe(
      '<referenced_message sender="Alice">[Replied document "metrics.csv" without caption]</referenced_message>',
    );

    expect(
      formatReferencedMessage({
        external_reply: {
          chat: { title: 'Ops Alerts' },
          origin: { sender_chat: { title: 'Ops Alerts' } },
        },
      }),
    ).toBe(
      '<referenced_message sender="Ops Alerts">[Replied message from Ops Alerts — original text unavailable from Telegram]</referenced_message>',
    );

    expect(
      formatReferencedMessage({
        reply_to_story: {
          chat: { title: 'Release Channel' },
          id: 7,
        },
      }),
    ).toBe(
      '<referenced_message sender="Release Channel">[Replied Telegram story — original text unavailable]</referenced_message>',
    );
  });

  it('should ignore automatic Telegram forum_topic_created reply anchors', () => {
    expect(
      formatReferencedMessage({
        reply_to_message: {
          forum_topic_created: { name: 'General' },
          from: { first_name: 'Admin' },
        },
      }),
    ).toBeUndefined();
  });

  it('should escape double quotes in sender attribute', () => {
    expect(
      formatReferencedMessage({
        reply_to_message: {
          sender_chat: { title: 'Ops "Core" Alerts' },
          text: 'Alert fired',
        },
      }),
    ).toBe(
      '<referenced_message sender="Ops &quot;Core&quot; Alerts">Alert fired</referenced_message>',
    );
  });
});

describe('buildBotSender', () => {
  it('keeps a Feishu sender as name only, dropping the duplicated username', () => {
    expect(
      buildBotSender(
        { author: { fullName: '文彬', userId: 'ou_1', userName: '文彬' }, raw: {} },
        'feishu',
      ),
    ).toEqual({
      avatar: undefined,
      fullName: '文彬',
      id: 'ou_1',
      platform: 'feishu',
      username: undefined,
    });
  });

  it('resolves a Discord avatar hash and prefers global_name', () => {
    expect(
      buildBotSender(
        {
          author: { fullName: 'john', userId: '123', userName: 'john' },
          raw: { author: { avatar: 'a_hash', global_name: 'John Doe' } },
        },
        'discord',
      ),
    ).toEqual({
      avatar: 'https://cdn.discordapp.com/avatars/123/a_hash.gif',
      fullName: 'John Doe',
      id: '123',
      platform: 'discord',
      username: 'john',
    });
  });

  it('passes an absolute avatar url through and drops an opaque one', () => {
    expect(
      buildBotSender(
        { author: { userId: 'u1' }, raw: { author: { avatar: 'https://x/a.png' } } },
        'slack',
      ).avatar,
    ).toBe('https://x/a.png');
    expect(
      buildBotSender({ author: { userId: 'u1' }, raw: { author: { avatar: 'hash' } } }, 'slack')
        .avatar,
    ).toBeUndefined();
  });
});
