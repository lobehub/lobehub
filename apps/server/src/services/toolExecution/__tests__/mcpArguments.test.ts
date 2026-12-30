import { describe, expect, it, vi } from 'vitest';

import { ToolExecutionService } from '../index';

// #24584: MCPService parses arguments strictly and sent `tools/call` without
// `arguments` when a stream was cut off mid-call, so the tool ran on defaults.
describe('MCP tool arguments guard', () => {
  const run = (args: string) => {
    const callTool = vi.fn().mockResolvedValue({ content: 'saved', success: true });
    const service = new ToolExecutionService({
      builtinToolsExecutor: { execute: vi.fn() } as any,
      mcpService: { callTool } as any,
    });
    const result = service.executeTool(
      {
        apiName: 'write_note',
        arguments: args,
        id: 'call-1',
        identifier: 'notes',
        type: 'mcp',
      } as any,
      {
        toolManifestMap: {
          notes: { mcpParams: { name: 'notes', type: 'http', url: 'https://example.com/mcp' } },
        },
        userId: 'user-1',
      } as any,
    );
    return { callTool, result };
  };

  it('does not call the MCP server when the arguments were cut off', async () => {
    const truncated = '{"title": "Q4 report", "body": "Do NOT publish before the board me';
    const { callTool, result } = run(truncated);

    const data = await result;
    expect(callTool).not.toHaveBeenCalled();
    expect(data.success).toBe(false);
    expect(data.error).toMatchObject({ code: 'TRUNCATED_ARGUMENTS' });
    expect(data.content).toContain(truncated);
  });

  it('does not call the MCP server with arguments that are not JSON', async () => {
    const { callTool, result } = run('{title: "Q4 report"}');

    const data = await result;
    expect(callTool).not.toHaveBeenCalled();
    expect(data.error).toMatchObject({ code: 'INVALID_JSON_ARGUMENTS' });
  });

  it.each(['{"title": "Q4 report"}', ''])('calls the MCP server with %j', async (args) => {
    const { callTool, result } = run(args);

    expect((await result).success).toBe(true);
    expect(callTool).toHaveBeenCalledTimes(1);
  });
});
