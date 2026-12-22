import type * as LobeConst from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MCPClient } from '@/libs/mcp';

import { MCPService } from './index';

const owner = { userId: 'user-1' };

const environment = vi.hoisted(() => ({ isDesktop: false }));

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<typeof LobeConst>()),
  get isDesktop() {
    return environment.isDesktop;
  },
}));

vi.mock('@/libs/mcp');

describe('MCPService cached sessions', () => {
  const stdioParams = {
    args: ['serve'],
    command: 'local-mcp',
    name: 'local-connector',
    type: 'stdio' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    environment.isDesktop = false;
    vi.mocked(MCPClient.prototype.listTools).mockResolvedValue([]);
    vi.mocked(MCPClient.prototype.callTool).mockResolvedValue({ content: [] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    environment.isDesktop = false;
  });

  it('isolates cached MCP sessions for the same URL with different credentials', async () => {
    const service = new MCPService();
    const base = { name: 'same-endpoint', type: 'http' as const, url: 'https://mcp.example.com' };
    await service.listRawTools(
      { ...base, auth: { type: 'bearer', token: 'first-token' } },
      { owner },
    );
    await service.listRawTools(
      { ...base, auth: { type: 'bearer', token: 'second-token' } },
      { owner },
    );
    await service.listRawTools(
      { ...base, auth: { type: 'bearer', token: 'first-token' } },
      { owner },
    );
    expect(MCPClient).toHaveBeenCalledTimes(2);
    expect(MCPClient.prototype.initialize).toHaveBeenCalledTimes(2);
  });

  it('never shares a cached session between users or workspaces with identical params', async () => {
    const service = new MCPService();
    const params = { name: 'public-server', type: 'http' as const, url: 'https://mcp.example.com' };
    for (const caller of [
      { userId: 'alice' },
      { userId: 'bob' },
      { userId: 'alice', workspaceId: 'ws-1' },
      { userId: 'bob', workspaceId: 'ws-1' },
    ]) {
      await service.listRawTools(params, { owner: caller });
    }
    expect(MCPClient).toHaveBeenCalledTimes(4);

    // The same account still reuses its own session, on every operation
    await service.listRawTools(params, { owner: { userId: 'alice' } });
    await service.callTool({
      argsStr: '{}',
      clientParams: params,
      owner: { userId: 'bob', workspaceId: 'ws-1' },
      toolName: 'echo',
    });
    await service.listRawTools(params, { owner: { userId: 'bob' } });
    expect(MCPClient).toHaveBeenCalledTimes(5);
  });

  it('keeps the session after an ordinary failure and replaces it only once it is dead', async () => {
    const service = new MCPService();
    const params = { name: 'stateful', type: 'http' as const, url: 'https://mcp.example.com' };
    const list = () => service.listRawTools(params, { owner });
    vi.mocked(MCPClient.prototype.listTools).mockRejectedValueOnce(new Error('Internal error'));
    await expect(list()).rejects.toThrow('Internal error');
    await list();
    expect(MCPClient).toHaveBeenCalledTimes(1);
    expect(MCPClient.prototype.disconnect).not.toHaveBeenCalled();

    vi.mocked(MCPClient.prototype.listTools).mockRejectedValueOnce(new Error('NoValidSessionId'));
    await list();
    expect(MCPClient).toHaveBeenCalledTimes(2);
    expect(MCPClient.prototype.disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps sessions apart for stdio servers that differ only in args', async () => {
    environment.isDesktop = true;
    const service = new MCPService();
    await service.listRawTools({ ...stdioParams, args: ['serve', '--a'] }, { owner });
    await service.listRawTools({ ...stdioParams, args: ['serve', '--b'] }, { owner });
    await service.listRawTools({ ...stdioParams, args: ['serve', '--a'] }, { owner });
    expect(MCPClient).toHaveBeenCalledTimes(2);
  });
});

describe('MCPService MCP Apps sessions', () => {
  const httpParams = { name: 'weather', type: 'http' as const, url: 'https://mcp.example.com' };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(MCPClient.prototype.callTool).mockResolvedValue({ content: [] });
    vi.mocked(MCPClient.prototype.getToolUiResourceUri).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([false, true])('isolates elicitation ownership with Apps=%s', async (mcpApps) => {
    const service = new MCPService();
    const host = { request: async () => ({ action: 'decline' as const }) };
    const call = (userId: string, interactive: boolean) =>
      service.callTool({
        argsStr: '{}',
        clientParams: httpParams,
        mcpApps,
        owner: { userId },
        toolName: 'forecast',
        elicitation: { ...(interactive && { host }) },
      });
    await call('user-a', false);
    await call('user-a', true);
    await call('user-b', true);
    await call('user-a', true);
    await call('user-a', false);
    expect(MCPClient).toHaveBeenCalledTimes(3);
    expect(MCPClient.prototype.callTool).toHaveBeenCalledTimes(5);
    const options = vi.mocked(MCPClient).mock.calls.map(([, options]) => options);
    expect(options).toEqual([
      { mcpApps, mcpEvents: false },
      { mcpApps, mcpEvents: false, elicitationEnabled: true },
      { mcpApps, mcpEvents: false, elicitationEnabled: true },
    ]);
  });

  it('advertises MCP Apps only on sessions for users with the flag, cached apart', async () => {
    const service = new MCPService();
    const call = (mcpApps: boolean) =>
      service.callTool({
        argsStr: '{}',
        clientParams: httpParams,
        mcpApps,
        owner,
        toolName: 'forecast',
      });

    await call(false);
    await call(true);
    await call(false);
    await call(true);

    // One session per capability set, each reused
    expect(MCPClient).toHaveBeenCalledTimes(2);
    expect(MCPClient).toHaveBeenNthCalledWith(1, httpParams, { mcpApps: false, mcpEvents: false });
    expect(MCPClient).toHaveBeenNthCalledWith(2, httpParams, { mcpApps: true, mcpEvents: false });
    expect(MCPClient.prototype.getToolUiResourceUri).toHaveBeenCalledTimes(2);
  });
});
