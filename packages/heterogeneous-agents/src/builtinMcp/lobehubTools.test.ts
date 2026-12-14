import { describe, expect, it, vi } from 'vitest';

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
