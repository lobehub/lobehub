import { afterEach, describe, expect, it, vi } from 'vitest';

import { ToolExecutionService } from './index';

describe('stdio MCP in a local agent eval', () => {
  const run = async (context: Record<string, unknown> = {}) => {
    const callTool = vi.fn().mockResolvedValue({ content: 'from the mock', success: true });
    const service = new ToolExecutionService({
      builtinToolsExecutor: { execute: vi.fn() } as any,
      mcpService: { callTool } as any,
    });
    const mcpParams = { args: ['mock.js'], command: 'node', name: 'gmail', type: 'stdio' };
    const result = await service.executeTool(
      { apiName: 'search', arguments: '{}', id: 'call-1', identifier: 'gmail', type: 'mcp' } as any,
      { toolManifestMap: { gmail: { mcpParams } }, userId: 'user-1', ...context } as any,
    );
    return { callTool, mcpParams, result };
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('calls the server in this process when EVAL_ALLOW_STDIO_MCP=1', async () => {
    vi.stubEnv('EVAL_ALLOW_STDIO_MCP', '1');
    const { callTool, mcpParams, result } = await run();

    expect(result.success).toBe(true);
    expect(callTool).toHaveBeenCalledWith(expect.objectContaining({ clientParams: mcpParams }));
  });

  it.each([
    ['without the opt-in', {}],
    ['in production', { EVAL_ALLOW_STDIO_MCP: '1', NODE_ENV: 'production' }],
  ])('still needs a device %s', async (_, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const { callTool, result } = await run();

    expect(result.error).toMatchObject({ code: 'MCP_GATEWAY_NOT_CONFIGURED' });
    expect(callTool).not.toHaveBeenCalled();
  });

  it('still refuses an agent share visitor', async () => {
    vi.stubEnv('EVAL_ALLOW_STDIO_MCP', '1');
    const { callTool, result } = await run({ agentShareVisitor: { shareId: 'share-1' } });

    expect(result.success).toBe(false);
    expect(callTool).not.toHaveBeenCalled();
  });
});
