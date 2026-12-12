import { describe, expect, it } from 'vitest';

import { resolveActionTagFromMatch } from '@/features/ChatInput/InputEditor/ActionTag/ActionTagPlugin';
import { extractSelectedToolsFromText } from '@/services/chat/mecha/toolPreload';

import { buildMcpChatDraft } from './useStartChatWithMcp';

describe('buildMcpChatDraft', () => {
  it('stages the server as a tool chip the runtime enables for the turn', () => {
    const draft = buildMcpChatDraft('tavily-ai-tavily-mcp', 'Tavily');

    expect(extractSelectedToolsFromText(draft)).toEqual([
      { identifier: 'tavily-ai-tavily-mcp', name: 'Tavily' },
    ]);
  });

  it('keeps a quoted name from breaking the chip attributes', () => {
    const draft = buildMcpChatDraft('id', 'Say "hi"');
    const match = /<(tool)(\s[^>]*?)?\/>/.exec(draft)!;

    expect(resolveActionTagFromMatch(match[1], match[2])).toMatchObject({
      actionCategory: 'tool',
      actionLabel: "Say 'hi'",
      actionType: 'id',
    });
  });
});
