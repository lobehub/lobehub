import { describe, expect, it } from 'vitest';

import type { ToolCallContent } from '@/libs/mcp';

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

/**
 * What tools of a real server return, recorded from the Python MCP SDK 1.30.0.
 * It wraps every return type that is not an object as `{ result }`, next to the
 * content blocks that already hold the value: one per list item.
 */
describe('toMcpModelContent of a Python MCP server', () => {
  const base64 = Buffer.alloc(30_720, 7).toString('base64');
  /** The structured copy of a content block spells out its empty fields. */
  const copyOf = (block: object) => ({ ...block, _meta: null, annotations: null });
  const text = (value: string) => ({ text: value, type: 'text' as const });
  const image = { data: base64, mimeType: 'image/png', type: 'image' as const };
  const audio = { data: base64, mimeType: 'audio/wav', type: 'audio' as const };

  /** Stores media as a run does: the block keeps a link in place of its bytes. */
  const upload = async (blocks: ToolCallContent[]) =>
    blocks.map((block) =>
      block.type === 'image' || block.type === 'audio'
        ? { ...block, data: `https://files.example.com/${block.type}` }
        : block,
    );
  const read = async (content: ToolCallContent[], structuredContent: unknown) =>
    toMcpModelContent(
      await MCPService.processToolCallResult({ content, structuredContent } as never, upload),
    );

  const long = Array.from({ length: 1000 }, (_, i) => `row ${i}: "数据"\n`).join('');
  it.each([
    ['str', [text('Sunny')], 'Sunny'],
    ['str that looks like a number', [text('20')], '20'],
    ['str that looks like JSON', [text('{"a": 1}')], '{"a": 1}'],
    ['str of several lines', [text('# Title\n\n  line \n')], '# Title\n\n  line \n'],
    ['long str', [text(long)], long],
    ['int', [text('42')], 42],
    ['float', [text('1.0')], 1],
    ['bool', [text('true')], true],
    ['list[str]', [text('a'), text('b\n\nc'), text('a')], ['a', 'b\n\nc', 'a']],
    ['list[str] of numbers', [text('1'), text('2')], ['1', '2']],
    ['list[int]', [text('1'), text('2')], [1, 2]],
    ['list[dict]', [text('{\n  "a": 1\n}'), text('{\n  "a": null\n}')], [{ a: 1 }, { a: null }]],
    ['list in one block, as FastMCP sends it', [text('["a","b"]')], ['a', 'b']],
  ])('reads a returned %s once', async (_, content, result) => {
    expect(await read(content, { result })).toBe(content.map((block) => block.text).join('\n\n'));
  });

  it('reads list[TextContent | ImageContent] as its text and image links', async () => {
    const content = [text('caption'), image, image, audio];

    expect(await read(content, { result: content.map(copyOf) })).toBe(
      'caption\n\n![](https://files.example.com/image)\n\n![](https://files.example.com/image)\n\n<resource type="audio" url="https://files.example.com/audio" />',
    );
  });

  it.each([
    ['ImageContent', image, '![](https://files.example.com/image)'],
    ['AudioContent', audio, '<resource type="audio" url="https://files.example.com/audio" />'],
    ['TextContent', text('hello'), 'hello'],
    [
      'ResourceLink',
      { name: 'a.csv', type: 'resource_link' as const, uri: 'https://example.com/a.csv' },
      '<resource type="resource_link">{"name":"a.csv","uri":"https://example.com/a.csv"}</resource>',
    ],
    [
      'EmbeddedResource',
      { resource: { text: 'body', uri: 'file:///a.txt' }, type: 'resource' as const },
      '<resource type="resource">{"text":"body","uri":"file:///a.txt"}</resource>',
    ],
  ])('reads a returned %s once', async (_, block, expected) => {
    const structured = copyOf(
      block.type === 'resource'
        ? { ...block, resource: { ...block.resource, _meta: null, mimeType: null } }
        : block,
    );
    expect(await read([block], structured)).toBe(expected);
  });

  it.each([
    ['another value', [text('Sunny')], { result: 'Rainy' }],
    ['a value the text only mentions', [text('It is 20 degrees')], { result: 20 }],
    ['a list with more items', [text('a')], { result: ['a', 'b'] }],
    ['a repeated item the text has once', [text('a')], { result: ['a', 'a'] }],
    ['a list in another order', [text('a'), text('b')], { result: ['b', 'a'] }],
    ['nested lists, which the SDK flattens', [text('1'), text('2')], { result: [[1], [2]] }],
    ['a null item, which the SDK drops', [text('a')], { result: ['a', null] }],
    ['another field next to result', [text('Sunny')], { result: 'Sunny', temperature: 20 }],
    ['a value under another name', [text('20')], { temperature: 20 }],
    ['an empty field the text leaves out', [text('{"a":1}')], { a: 1, b: null }],
    ['an empty item, which has no text', [text('ok'), text('err')], { result: ['ok', '', 'err'] }],
    [
      'annotations the block does not have',
      [text('a')],
      { ...text('a'), annotations: { priority: 1 } },
    ],
  ])('still adds %s', async (_, content, structured) => {
    expect(await read(content, structured)).toBe(
      `${content.map((block) => block.text).join('\n\n')}\n\n${JSON.stringify(structured)}`,
    );
  });

  it('still adds an item whose block is not part of the text', async () => {
    const structured = { result: ['ok', '', { type: 'chart', value: 1 }] };
    const content = [text('ok'), text(''), { type: 'chart', value: 1 }];

    expect(await read(content as never, structured)).toBe(`ok\n\n${JSON.stringify(structured)}`);
  });

  it('still adds media the block does not stand for', async () => {
    const link = '![](https://files.example.com/image)';
    const original = { ...image, data: 'https://example.com/original.png' };
    expect(await read([image], original)).toBe(`${link}\n\n${JSON.stringify(original)}`);

    // Stored as an image block, which has no place for the resource's URI
    const resource = { blob: base64, mimeType: 'image/png', uri: 'file:///a.png' };
    expect(await read([image], { resource, type: 'resource' })).toBe(
      `${link}\n\n${JSON.stringify({ resource: { ...resource, blob: '[base64 omitted]' }, type: 'resource' })}`,
    );
  });

  it.each([
    [{ blob: '3b18e512dba79e4c8300dd08aeb37f8e728b8dad', mimeType: 'image/png', path: 'logo.png' }],
    [{ data: 'img_01HXYZ', type: 'image' }],
    [{ data: 'Sales chart 2025', type: 'image' }],
    [{ data: 'Sales by region and month '.repeat(20), type: 'image' }],
  ])('keeps short IDs and plain text in a media field: %o', async (structured) => {
    expect(await read([text('Done')], structured)).toBe(`Done\n\n${JSON.stringify(structured)}`);
  });

  // An MCP server chooses these; the limit only tells linear from quadratic, which took 10s or more
  it.each([
    ['a repeated data URL prefix', [text('Done')], { result: 'data:image/'.repeat(100_000) }],
    [
      'many blocks and many fields',
      Array.from({ length: 5000 }, () => text('{"a":1}')),
      Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`key${i}`, i])),
    ],
    [
      'many blocks and many items',
      Array.from({ length: 5000 }, (_, i) => text(`{"a":${i}}`)),
      { result: Array.from({ length: 5000 }, (_, i) => ({ a: i + 1 })) },
    ],
  ])('reads %s without blocking the process', async (_, content, structured) => {
    const result = await MCPService.processToolCallResult({
      content,
      structuredContent: structured,
    } as never);
    const start = performance.now();
    const read = toMcpModelContent(result);

    expect(performance.now() - start).toBeLessThan(2000);
    expect(read.endsWith(JSON.stringify(structured))).toBe(true);
  });

  it.each([
    ['objects', '{"a":', '}'],
    ['lists', '[', ']'],
  ])('keeps the text of a result with deeply nested %s', async (_, open, close) => {
    const nested = `{"result":${open.repeat(10_000)}1${close.repeat(10_000)}}`;

    expect(await read([text('Done')], JSON.parse(nested))).toBe(`Done\n\n${nested}`);
    expect(await read([], JSON.parse(nested))).toBe(nested);
    const link = {
      _meta: JSON.parse(nested),
      name: 'a',
      type: 'resource_link' as const,
      uri: 'file:///a',
    };
    expect(await read([text('Done'), link], { ok: true })).toMatch(/^Done\n\n[^]*\{"ok":true\}$/);
  });

  it('gives a result that has no text its structure', async () => {
    expect(await read([], { result: null })).toBe('{"result":null}');
    expect(await read([], { result: [] })).toBe('{"result":[]}');
    expect(await read([text('')], { result: '' })).toBe('{"result":""}');
  });

  it('adds output with media but never its base64', async () => {
    const structured = {
      cover: copyOf(image),
      inline: `before ![](data:image/png;base64,${base64}) after`,
      linked: { ...image, data: 'https://example.com/a.png' },
      sound: { data: base64, media_type: 'audio/wav', type: 'base64' },
      title: 'Report',
    };

    const content = await read([text('Done')], structured);

    expect(content).not.toContain(base64.slice(0, 64));
    expect(JSON.parse(content.slice('Done\n\n'.length))).toEqual({
      cover: { ...copyOf(image), data: '[base64 omitted]' },
      inline: 'before ![](data:image/png;base64,[base64 omitted]) after',
      linked: { ...image, data: 'https://example.com/a.png' },
      sound: { data: '[base64 omitted]', media_type: 'audio/wav', type: 'base64' },
      title: 'Report',
    });
  });

  it('adds output whose fields only look like a content block', async () => {
    const structured = {
      resource: { blob: 'x', mimeType: ['image/png'] },
      type: 'resource',
    };

    expect(await read([text('Done')], structured)).toBe(`Done\n\n${JSON.stringify(structured)}`);
  });

  it('says that an image exists when only the structured output has it', async () => {
    const content = await read([text('Done')], { result: [copyOf(image)] });

    expect(content).toBe(
      `Done\n\n${JSON.stringify({ result: [{ ...copyOf(image), data: '[base64 omitted]' }] })}`,
    );
  });
});
