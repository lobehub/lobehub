import { describe, expect, it } from 'vitest';

import { parseSelectedToolsFromEditorData } from '@/store/chat/slices/agentRun/actions/entries/commandBus/parseCommands';

import { buildMcpChatDraft } from './useStartChatWithMcp';

describe('buildMcpChatDraft', () => {
  it('stages the server as a tool chip the send enables for the turn', () => {
    const { editorData } = buildMcpChatDraft('microsoftdocs-mcp', 'Microsoft Learn');

    // The send reads selected tools from editor JSON only; a Markdown-only
    // draft rendered an empty composer and enabled nothing.
    expect(parseSelectedToolsFromEditorData(editorData)).toEqual([
      { identifier: 'microsoftdocs-mcp', name: 'Microsoft Learn' },
    ]);
  });

  it('keeps a quoted name from breaking the Markdown chip attributes', () => {
    const { editorData, text } = buildMcpChatDraft('id', 'Say "hi"');

    expect(text).toBe(`<tool name="id" label="Say 'hi'" /> `);
    expect(parseSelectedToolsFromEditorData(editorData)).toEqual([
      { identifier: 'id', name: "Say 'hi'" },
    ]);
  });
});
