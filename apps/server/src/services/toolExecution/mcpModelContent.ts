import { isEqual } from 'es-toolkit';

const serializes = (text: unknown, value: unknown) => {
  if (typeof text !== 'string') return false;
  try {
    return isEqual(JSON.parse(text), value);
  } catch {
    return false;
  }
};

/**
 * What the model reads of an MCP call the server or a device ran: the text of
 * its content blocks, as the client path gives it. The raw `CallToolResult`
 * stays in the tool message's state for the UI (MCP Apps, the Debug pane):
 * serializing it here sent every text block to the model twice, and its `_meta`
 * too.
 *
 * A result without an MCP App view adds its `structuredContent` when no text
 * block already serializes it (the MCP spec asks tools to do both). A view's
 * result gives its text only: MCP Apps keeps structured output for the view.
 */
export const toMcpModelContent = (result: any): string => {
  const state = result?.state;
  if (!state || typeof state !== 'object' || typeof result.content !== 'string')
    return JSON.stringify(result);

  const { content: blocks, mcpApp, structuredContent } = state;
  if (mcpApp || structuredContent === undefined || structuredContent === null)
    return result.content;

  const carried =
    serializes(result.content, structuredContent) ||
    (Array.isArray(blocks) &&
      blocks.some((block) => block?.type === 'text' && serializes(block.text, structuredContent)));
  if (carried) return result.content;

  const structured = JSON.stringify(structuredContent);
  return result.content ? `${result.content}\n\n${structured}` : structured;
};
