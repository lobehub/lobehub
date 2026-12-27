import { describe, expect, it } from 'vitest';

import { resolveReplyLine } from './replyLine';

const reply = {
  content: '公钥藏在 witness script 里',
  id: 'reply-1',
  messageId: 'msg_source',
  senderName: 'Sienna',
  source: 'message' as const,
};

describe('resolveReplyLine', () => {
  it('takes the message reply among other context selections', () => {
    expect(
      resolveReplyLine('看这里', [
        { content: 'const a = 1', filePath: 'a.ts', id: 'code-1', source: 'code' },
        reply,
      ]),
    ).toEqual({ kind: 'reply', reply });
  });

  it('prefers the selected quote of a bot-channel referenced message', () => {
    expect(
      resolveReplyLine(
        '<speaker id="1" username="jianxu" nickname="JianXu" />\n<referenced_message sender="Bob"><full_message>整段原文</full_message><selected_quote>查一下天气</selected_quote></referenced_message>\n你怎么看',
        undefined,
      ),
    ).toEqual({ kind: 'reference', sender: 'Bob', text: '查一下天气' });
  });

  it('falls back to the whole referenced message', () => {
    expect(
      resolveReplyLine(
        '<referenced_message sender="Bob">@Lobo 查一下明天的天气</referenced_message>\n你怎么看',
        [],
      ),
    ).toEqual({ kind: 'reference', sender: 'Bob', text: '@Lobo 查一下明天的天气' });
  });

  it('finds nothing in a plain message', () => {
    expect(resolveReplyLine('hello', [])).toBeUndefined();
    expect(resolveReplyLine(undefined, undefined)).toBeUndefined();
  });
});
