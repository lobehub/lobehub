import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { runGatewayMcpCall } from './gatewayMcpCall';

const mcpCall = {
  apiName: 'form',
  arguments: '{}',
  identifier: 'fixture',
  params: { args: [], command: 'node', name: 'fixture', type: 'stdio' as const },
};

const connectedClient = () =>
  Object.assign(new EventEmitter(), { connectionStatus: 'connected' as const });

describe('runGatewayMcpCall', () => {
  it('ends the questions of a call once the connection that delivered it drops', async () => {
    const client = connectedClient();
    let cancelOn: AbortSignal | undefined;
    let finish!: () => void;
    const handler = vi.fn(async (_call: unknown, context: { cancelOn: AbortSignal }) => {
      cancelOn = context.cancelOn;
      await new Promise<void>((resolve) => (finish = resolve));
      return { content: 'cancel', success: true };
    });

    const running = runGatewayMcpCall(handler, client, mcpCall);
    await vi.waitFor(() => expect(cancelOn).toBeDefined());
    expect(cancelOn!.aborted).toBe(false);
    client.emit('status_changed', 'reconnecting');
    expect(cancelOn!.aborted).toBe(true);
    finish();

    await expect(running).resolves.toEqual({ content: 'cancel', success: true });
    expect(handler.mock.calls[0][0]).toEqual(mcpCall);
  });

  it('stops watching the connection once the call ends', async () => {
    const client = connectedClient();
    await runGatewayMcpCall(async () => ({ content: '', success: true }), client, mcpCall);
    expect(client.listenerCount('status_changed')).toBe(0);
  });

  it('fails a call without connection params or a handler', async () => {
    const client = connectedClient();
    await expect(
      runGatewayMcpCall(vi.fn(), client, { ...mcpCall, params: undefined }),
    ).rejects.toThrow('missing connection params');
    await expect(runGatewayMcpCall(null, client, mcpCall)).rejects.toThrow('No MCP call handler');
  });
});
