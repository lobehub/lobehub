import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildLobeHubMcpTools,
  formatSearchResult,
  LOBEHUB_EXEC_TOOL_NAME,
  LOBEHUB_SEARCH_TOOL_NAME,
  type LobeHubToolPort,
} from './lobehubTools';

const setup = (port: Partial<LobeHubToolPort> = {}) => {
  const full: LobeHubToolPort = {
    exec: vi.fn(async () => ({ content: 'ok', success: true })),
    search: vi.fn(async () => ({ categories: [], kind: 'categories' as const })),
    ...port,
  };
  const tools = buildLobeHubMcpTools(full);
  const byName = (name: string) => tools.find((t) => t.name === name)!;
  return {
    port: full,
    search: byName(LOBEHUB_SEARCH_TOOL_NAME),
    exec: byName(LOBEHUB_EXEC_TOOL_NAME),
  };
};

describe('buildLobeHubMcpTools', () => {
  it('exposes exactly the search and exec tools', () => {
    expect(buildLobeHubMcpTools(setup().port).map((t) => t.name)).toEqual([
      LOBEHUB_SEARCH_TOOL_NAME,
      LOBEHUB_EXEC_TOOL_NAME,
    ]);
  });

  it('forwards a search for the operation with only the known arguments', async () => {
    const { port, search } = setup();
    await search.handler('op_1', { bogus: true, category: 'github', limit: 3, query: 'issues' });
    expect(port.search).toHaveBeenCalledWith('op_1', {
      category: 'github',
      limit: 3,
      query: 'issues',
    });
  });

  it('forwards an exec and returns the tool content', async () => {
    const { port, exec } = setup();
    const result = await exec.handler('op_1', {
      api: 'list_issues',
      arguments: { repo: 'lobehub/lobehub' },
      identifier: 'github',
    });
    expect(port.exec).toHaveBeenCalledWith('op_1', {
      api: 'list_issues',
      arguments: { repo: 'lobehub/lobehub' },
      identifier: 'github',
    });
    expect(result).toEqual({ content: [{ text: 'ok', type: 'text' }] });
  });

  it('marks a failed tool call as an error', async () => {
    const { exec } = setup({
      exec: async () => ({
        content: 'Repository not found',
        error: { message: 'nf' },
        success: false,
      }),
    });
    const result = await exec.handler('op_1', { api: 'a', identifier: 'b' });
    expect(result).toEqual({
      content: [{ text: 'Repository not found', type: 'text' }],
      isError: true,
    });
  });

  it('reports a transport failure instead of throwing', async () => {
    const { exec, search } = setup({
      exec: async () => {
        throw new Error('trpc failed: 403 Operation token does not grant this request');
      },
      search: async () => {
        throw new Error('offline');
      },
    });
    expect((await exec.handler('op_1', { api: 'a', identifier: 'b' })).isError).toBe(true);
    expect((await search.handler('op_1', {})).isError).toBe(true);
  });

  it('refuses an exec without an identifier or api', async () => {
    const { port, exec } = setup();
    expect((await exec.handler('op_1', { api: 'a' })).isError).toBe(true);
    expect(port.exec).not.toHaveBeenCalled();
  });
});

describe('lobehub_exec with pictures', () => {
  const png = (size = 64) => {
    const bytes = Buffer.alloc(size);
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
    return bytes;
  };
  const run = (count: number) =>
    setup({
      exec: async () => ({
        content: 'Pictures of the pages',
        images: Array.from({ length: count }, (_, i) => ({ url: `https://files.test/${i + 1}` })),
        success: true,
      }),
    }).exec.handler('op_1', { api: 'render', identifier: 'pictures' });
  const stubFiles = (respond: (n: number) => Response) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => respond(Number(url.split('/').pop()))),
    );

  afterEach(() => vi.unstubAllGlobals());

  it('gives the agent the pictures after the text, in order', async () => {
    stubFiles((n) => new Response(png(63 + n)));

    expect(await run(2)).toEqual({
      content: [
        { text: 'Pictures of the pages', type: 'text' },
        { data: png(64).toString('base64'), mimeType: 'image/png', type: 'image' },
        { data: png(65).toString('base64'), mimeType: 'image/png', type: 'image' },
      ],
    });
  });

  it('says which picture is missing and keeps the others', async () => {
    stubFiles((n) => {
      if (n === 1) return new Response('gone', { status: 404 });
      // A login page served with an image header must not reach the model as an image.
      if (n === 2) return new Response('<html>', { headers: { 'content-type': 'image/png' } });
      if (n === 3) return new Response(png(3_750_001));
      return new Response(png());
    });

    const { content, isError } = await run(4);

    expect(isError).toBeUndefined();
    expect(content.map((block) => (block.type === 'text' ? block.text : block.mimeType))).toEqual([
      'Pictures of the pages',
      '[Image 1 could not be shown: HTTP 404]',
      '[Image 2 could not be shown: not a supported image]',
      expect.stringContaining('[Image 3 could not be shown: '),
      'image/png',
    ]);
  });

  it('keeps one result within what a model request can carry', async () => {
    stubFiles(() => new Response(png(3_000_000)));
    const large = await run(5);
    expect(large.content.filter((block) => block.type === 'image')).toHaveLength(4);
    expect(large.content.at(-1)).toMatchObject({ text: expect.stringContaining('ask for fewer') });

    stubFiles(() => new Response(png()));
    const many = await run(22);
    expect(many.content.filter((block) => block.type === 'image')).toHaveLength(20);
    expect(many.content.at(-1)).toMatchObject({ text: expect.stringContaining('2 more images') });
  });
});

describe('formatSearchResult', () => {
  it('lists categories with their tool counts', () => {
    const text = formatSearchResult({
      categories: [
        {
          apiCount: 12,
          description: 'Repositories and issues',
          identifier: 'github',
          source: 'connector',
          title: 'GitHub',
        },
      ],
      kind: 'categories',
    });
    expect(text).toContain('- github (connector, 12 tools): GitHub — Repositories and issues');
  });

  it('returns tools with their parameter schemas', () => {
    const text = formatSearchResult({
      kind: 'tools',
      tools: [
        {
          api: 'list_issues',
          description: 'List issues',
          identifier: 'github',
          parameters: { properties: { repo: { type: 'string' } }, type: 'object' },
          source: 'connector',
          title: 'GitHub',
        },
      ],
      total: 4,
    });
    expect(JSON.parse(text)).toEqual({
      shown: 1,
      tools: [
        {
          api: 'list_issues',
          description: 'List issues',
          identifier: 'github',
          parameters: { properties: { repo: { type: 'string' } }, type: 'object' },
        },
      ],
      total: 4,
    });
  });

  it('says so when nothing matches', () => {
    expect(formatSearchResult({ kind: 'tools', tools: [], total: 0 })).toMatch(/No matching/);
  });
});
