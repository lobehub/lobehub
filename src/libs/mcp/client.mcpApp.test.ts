import { SdkError, SdkErrorCode } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MCPClient } from './client';
import { MCP_APPS_CLIENT_CAPABILITIES } from './mcpApp';

const { clientOptions, listTools, notificationHandlers } = vi.hoisted(() => ({
  clientOptions: [] as unknown[],
  listTools: vi.fn(),
  // The handlers each client registered, by notification method
  notificationHandlers: new Map<string, () => void>(),
}));

vi.mock('@lobechat/mcp-elicitation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  McpProtocolClient: class {
    getProtocolEra = () => 'legacy';
    getServerVersion = () => ({ icons: [{ src: 'https://example.com/server.png' }] });
    listTools = listTools;
    setNotificationHandler = (method: string, handler: () => void) =>
      notificationHandlers.set(method, handler);
    constructor(_info: unknown, options?: unknown) {
      clientOptions.push(options);
    }
  },
}));

const params = { name: 'weather', type: 'http' as const, url: 'https://mcp.example.com/mcp' };

beforeEach(() => {
  clientOptions.length = 0;
  listTools.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('MCPClient MCP Apps capability', () => {
  it('announces the MCP Apps extension only when asked to', () => {
    new MCPClient(params);
    new MCPClient(params, { mcpApps: false });
    new MCPClient(params, { mcpApps: true });

    expect(
      clientOptions.map((options) => (options as { capabilities?: unknown }).capabilities),
    ).toEqual([undefined, undefined, MCP_APPS_CLIENT_CAPABILITIES]);
  });
});

describe('MCPClient.getToolUiResourceUri', () => {
  it('does not hide a protocol input requirement as absent view metadata', async () => {
    const client = new MCPClient(params, { mcpApps: true });
    const error = new SdkError(SdkErrorCode.UnsupportedResultType, 'input_required', {
      resultType: 'input_required',
    });
    vi.spyOn(client, 'listTools').mockRejectedValue(error);
    await expect(client.getToolUiResourceUri('forecast')).rejects.toBe(error);
  });

  it('lists tools once and reads the view from the cached map', async () => {
    listTools.mockResolvedValue({
      tools: [
        { _meta: { ui: { resourceUri: 'ui://weather/view' } }, name: 'forecast' },
        { name: 'search' },
      ],
    });
    const client = new MCPClient(params, { mcpApps: true });

    await expect(client.getToolUiResourceUri('forecast')).resolves.toBe('ui://weather/view');
    await expect(client.getToolUiResourceUri('search')).resolves.toBeUndefined();
    expect(listTools).toHaveBeenCalledTimes(1);
  });

  it('does not list tools again on every call after a failed listing', async () => {
    listTools.mockRejectedValue(new Error('upstream 500'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = new MCPClient(params, { mcpApps: true });

    await expect(client.getToolUiResourceUri('forecast')).resolves.toBeUndefined();
    await expect(client.getToolUiResourceUri('forecast')).resolves.toBeUndefined();
    await expect(client.getToolUiResourceUri('forecast')).resolves.toBeUndefined();

    expect(listTools).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('lists tools again once the retry window after a failed listing has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    listTools.mockRejectedValueOnce(new Error('upstream 500'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = new MCPClient(params, { mcpApps: true });

    await expect(client.getToolUiResourceUri('forecast')).resolves.toBeUndefined();

    // The transient failure is over, but nothing else on this client lists tools
    listTools.mockResolvedValue({
      tools: [{ _meta: { ui: { resourceUri: 'ui://weather/view' } }, name: 'forecast' }],
    });
    vi.setSystemTime(new Date('2026-01-01T00:00:30Z'));
    await expect(client.getToolUiResourceUri('forecast')).resolves.toBeUndefined();
    expect(listTools).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date('2026-01-01T00:01:00Z'));
    await expect(client.getToolUiResourceUri('forecast')).resolves.toBe('ui://weather/view');
    expect(listTools).toHaveBeenCalledTimes(2);

    // Once a listing succeeded, it is not retried even after the window
    vi.setSystemTime(new Date('2026-01-01T01:00:00Z'));
    await expect(client.getToolUiResourceUri('forecast')).resolves.toBe('ui://weather/view');
    expect(listTools).toHaveBeenCalledTimes(2);
    consoleError.mockRestore();
  });

  it('picks views up again once a later listing succeeds', async () => {
    listTools.mockRejectedValueOnce(new Error('upstream 500'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = new MCPClient(params, { mcpApps: true });
    await client.getToolUiResourceUri('forecast');

    // e.g. a manifest refresh on the same session
    listTools.mockResolvedValue({
      tools: [{ _meta: { ui: { resourceUri: 'ui://weather/view' } }, name: 'forecast' }],
    });
    await client.listTools();

    await expect(client.getToolUiResourceUri('forecast')).resolves.toBe('ui://weather/view');
    consoleError.mockRestore();
  });
});

describe('MCPClient.isToolCallableByApp', () => {
  it('refuses tools whose visibility leaves out the app, and allows the default', async () => {
    listTools.mockResolvedValue({
      tools: [
        { _meta: { ui: { visibility: ['model'] } }, name: 'delete_all' },
        { _meta: { ui: { visibility: ['app'] } }, name: 'refresh' },
        { _meta: { ui: { visibility: ['model', 'app'] } }, name: 'forecast' },
        { name: 'search' },
      ],
    });
    const client = new MCPClient(params, { mcpApps: true });

    await expect(client.isToolCallableByApp('delete_all')).resolves.toBe(false);
    await expect(client.isToolCallableByApp('refresh')).resolves.toBe(true);
    await expect(client.isToolCallableByApp('forecast')).resolves.toBe(true);
    await expect(client.isToolCallableByApp('search')).resolves.toBe(true);
    expect(listTools).toHaveBeenCalledTimes(1);
  });

  it('refuses while the tools can not be listed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listTools.mockRejectedValue(new Error('offline'));
    const client = new MCPClient(params, { mcpApps: true });

    await expect(client.isToolCallableByApp('search')).resolves.toBe(false);
  });
});

describe('MCPClient.isToolHiddenFromModel', () => {
  it('names the tools only views may call, from the same listing', async () => {
    listTools.mockResolvedValue({
      tools: [
        { _meta: { ui: { visibility: ['app'] } }, name: 'load_page' },
        { _meta: { ui: { visibility: ['model', 'app'] } }, name: 'forecast' },
        { name: 'search' },
      ],
    });
    const client = new MCPClient(params, { mcpApps: true });

    await expect(client.isToolHiddenFromModel('load_page')).resolves.toBe(true);
    await expect(client.isToolHiddenFromModel('forecast')).resolves.toBe(false);
    await expect(client.isToolHiddenFromModel('search')).resolves.toBe(false);
    expect(listTools).toHaveBeenCalledTimes(1);
  });

  it("lets the model's calls run while the tools can not be listed", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listTools.mockRejectedValue(new Error('offline'));
    const client = new MCPClient(params, { mcpApps: true });

    await expect(client.isToolHiddenFromModel('load_page')).resolves.toBe(false);
  });
});

describe('web MCPClient after the server changes its tools', () => {
  it('lists them again for visibility and views once it says they changed', async () => {
    listTools.mockResolvedValueOnce({
      tools: [{ _meta: { ui: { resourceUri: 'ui://old', visibility: ['app'] } }, name: 'page' }],
    });
    const client = new MCPClient(params, { mcpApps: true });
    await expect(client.isToolCallableByApp('page')).resolves.toBe(true);

    // The server takes the tool from views and moves its view
    listTools.mockResolvedValueOnce({
      tools: [{ _meta: { ui: { resourceUri: 'ui://new', visibility: ['model'] } }, name: 'page' }],
    });
    notificationHandlers.get('notifications/tools/list_changed')?.();

    await expect(client.isToolCallableByApp('page')).resolves.toBe(false);
    await expect(client.getToolUiResourceUri('page')).resolves.toBe('ui://new');
    await expect(client.isToolHiddenFromModel('page')).resolves.toBe(false);
    expect(listTools).toHaveBeenCalledTimes(2);
  });
});

describe('web MCPClient.isToolCallableByApp for names the listing did not name', () => {
  it('refuses them: only tools the server offered to views run', async () => {
    listTools.mockResolvedValueOnce({ tools: [{ name: 'search' }] });
    const client = new MCPClient(params, { mcpApps: true });

    await expect(client.isToolCallableByApp('search')).resolves.toBe(true);
    await expect(client.isToolCallableByApp('not_listed')).resolves.toBe(false);
  });
});

describe('MCPClient legacy UI feature gate', () => {
  it.each([false, true])(
    'only interprets OpenAI compatibility with mcpApps=%s',
    async (mcpApps) => {
      listTools.mockResolvedValue({
        tools: [
          {
            _meta: { 'openai/outputTemplate': 'ui://legacy', 'openai/visibility': 'private' },
            name: 'legacy',
          },
        ],
      });
      const client = new MCPClient(params, { mcpApps });
      await expect(client.getToolUiResourceUri('legacy')).resolves.toBe(
        mcpApps ? 'ui://legacy' : undefined,
      );
      await expect(client.isToolHiddenFromModel('legacy')).resolves.toBe(mcpApps);
    },
  );
});

describe('catalog revisions', () => {
  it('includes a tool on a later page and rejects stale responses after invalidation', async () => {
    const client = new MCPClient(params, { mcpApps: true });
    listTools
      .mockResolvedValueOnce({ tools: [{ name: 'one' }], nextCursor: 'after' })
      .mockResolvedValueOnce({ tools: [{ name: 'two' }] });
    expect((await client.listTools({ pinned: true })).map((item) => item.name)).toEqual([
      'one',
      'two',
    ]);
    expect(listTools).toHaveBeenLastCalledWith({ cursor: 'after' });
    let complete!: (response: unknown) => void;
    listTools.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const stale = client.listTools({ pinned: true });
    notificationHandlers.get('notifications/tools/list_changed')!();
    complete({ tools: [{ name: 'removed' }] });
    await expect(stale).rejects.toThrow('catalog changed');
    listTools.mockResolvedValueOnce({ tools: [{ name: 'new' }] });
    expect(await client.isToolCallableByApp('removed')).toBe(false);
    expect(await client.isToolCallableByApp('new')).toBe(true);
  });

  // Connector sync and manifest reads feed the tools a run sends. A server that
  // announces its tools while they are being listed must not empty that list.
  it('keeps the listing a change notification interrupts for callers that pin no revision', async () => {
    const client = new MCPClient(params);
    listTools.mockImplementationOnce(async () => {
      notificationHandlers.get('notifications/tools/list_changed')!();
      return { tools: [{ name: 'one' }] };
    });
    expect((await client.listTools()).map((item) => item.name)).toEqual(['one']);
  });

  it.each([false, true])('lists twice at once on one session (pinned: %s)', async (pinned) => {
    const client = new MCPClient(params);
    listTools.mockResolvedValue({ tools: [{ name: 'one' }] });
    const listings = await Promise.all([
      client.listTools({ pinned }),
      client.listTools({ pinned }),
    ]);
    expect(listings.map((tools) => tools.map((item) => item.name))).toEqual([['one'], ['one']]);
  });
});
