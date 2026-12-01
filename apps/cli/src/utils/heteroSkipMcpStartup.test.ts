import { describe, expect, it, vi } from 'vitest';

import { dispatchHeteroControl } from './heteroControl';
import { HETERO_SKIP_MCP_STARTUP_COMMAND } from './heteroSkipMcpStartup';

const skip = (skipMcpStartup?: () => boolean) =>
  dispatchHeteroControl(
    { command: HETERO_SKIP_MCP_STARTUP_COMMAND, createdAt: 1, id: 'ctl-1', params: {} },
    {
      operationId: 'op-1',
      sendControlRequest: () => undefined,
      signal: new AbortController().signal,
      skipMcpStartup,
    },
  );

describe('skip_mcp_startup control', () => {
  it('sends the held first message', async () => {
    const skipMcpStartup = vi.fn(() => true);

    await expect(skip(skipMcpStartup)).resolves.toEqual({
      data: { skipped: true },
      status: 'ok',
    });
    expect(skipMcpStartup).toHaveBeenCalledOnce();
  });

  it('reports a run that already sent it', async () => {
    await expect(skip(() => false)).resolves.toEqual({ data: { skipped: false }, status: 'ok' });
  });

  it('fails for a run that does not wait for MCP servers', async () => {
    await expect(skip()).resolves.toMatchObject({ status: 'error' });
  });
});
