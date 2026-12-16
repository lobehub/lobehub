import { describe, expect, it } from 'vitest';

import { MCPService } from '../mcp';
import { toMcpModelContent } from './mcpModelContent';

type RawMcpToolCallResult = Parameters<typeof MCPService.processToolCallResult>[0] & {
  _meta?: Record<string, unknown>;
  structuredContent?: Record<string, unknown>;
};

/** A server MCP call's result, as `MCPService.callTool` returns it. */
const processed = (raw: RawMcpToolCallResult) => MCPService.processToolCallResult(raw);

describe('toMcpModelContent', () => {
  it('gives the model the text of a result once, not again from its raw MCP state', async () => {
    const text = '[{"name":"lobehub","stars":1}]';
    const result = await processed({ content: [{ text, type: 'text' }] });

    const content = toMcpModelContent(result);

    expect(content).toBe(text);
    expect(content.split(text)).toHaveLength(2);
  });

  it('joins several content blocks the way the stored text does', async () => {
    const result = await processed({
      content: [
        { text: 'first', type: 'text' },
        { data: 'https://files.example.com/a.png', mimeType: 'image/png', type: 'image' },
        { text: 'second', type: 'text' },
      ],
    });

    expect(toMcpModelContent(result)).toBe(
      'first\n\n![](https://files.example.com/a.png)\n\nsecond',
    );
  });

  it('keeps the resource links a result returns', async () => {
    const result = await processed({
      content: [
        { text: 'Exported', type: 'text' },
        {
          _meta: { view: 'only' },
          mimeType: 'text/csv',
          name: 'report.csv',
          type: 'resource_link',
          uri: 'https://files.example.com/report.csv',
        },
      ],
    });

    const content = toMcpModelContent(result);

    expect(content).toBe(
      'Exported\n\n<resource type="resource_link">{"mimeType":"text/csv","name":"report.csv","uri":"https://files.example.com/report.csv"}</resource>',
    );
  });

  it('gives an error result its message once', async () => {
    const result = await processed({
      content: [{ text: 'Not Found', type: 'text' }],
      isError: true,
    });

    expect(toMcpModelContent(result)).toBe('Not Found');
  });

  it('gives the structured output of a result without text', async () => {
    const result = await processed({ content: [], structuredContent: { temperature: 20 } });

    expect(JSON.parse(toMcpModelContent(result))).toEqual({ temperature: 20 });
  });

  it('adds structured output the text does not carry', async () => {
    const result = await processed({
      content: [{ text: 'Sunny', type: 'text' }],
      structuredContent: { temperature: 20 },
    });

    expect(toMcpModelContent(result)).toBe('Sunny\n\n{"temperature":20}');
  });

  it('does not repeat structured output a text block already serializes', async () => {
    // The MCP spec asks a tool with structured output to also return it as text
    const structuredContent = { items: [{ id: 1 }], total: 1 };
    const text = JSON.stringify(structuredContent, null, 2);
    const result = await processed({
      content: [
        { text: 'Found 1 item', type: 'text' },
        { text, type: 'text' },
      ],
      structuredContent,
    });

    expect(toMcpModelContent(result)).toBe(`Found 1 item\n\n${text}`);
  });

  it('keeps _meta and the raw state out of model context', async () => {
    const result = await processed({
      _meta: { view: { token: 'view-only' } },
      content: [{ text: 'failed', type: 'text' }],
      isError: true,
    });

    expect(toMcpModelContent(result)).toBe('failed');
  });

  it("gives a view's result its text only, keeping structured output for the view", async () => {
    const result = await processed({
      content: [{ text: 'Found 1 row', type: 'text' }],
      structuredContent: { rows: ['secret'] },
    });
    (result.state as any).mcpApp = { resourceUri: 'ui://rows' };

    expect(toMcpModelContent(result)).toBe('Found 1 row');
  });

  it('serializes a result that is not an MCP call result', () => {
    expect(toMcpModelContent({ ok: true })).toBe('{"ok":true}');
  });
});
