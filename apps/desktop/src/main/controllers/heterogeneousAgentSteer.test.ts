import { describe, expect, it, vi } from 'vitest';

import { cancelSteeredMessage } from './heterogeneousAgentSteer';

const params = { messageId: 'msg-1', sessionId: 'ipc-1' };

describe('cancelSteeredMessage', () => {
  it('takes the message back out of a Claude Code SDK session', async () => {
    const cancelSteer = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const session = { agentType: 'claude-code', sdkSession: { cancelSteer } } as any;

    await expect(cancelSteeredMessage(session, params)).resolves.toEqual({ status: 'cancelled' });
    await expect(cancelSteeredMessage(session, params)).resolves.toEqual({ status: 'read' });
    expect(cancelSteer).toHaveBeenCalledWith('msg-1');
  });

  it('asks a live Claude Code CLI to drop it from its queue', async () => {
    const sendControlRequest = vi.fn(() => ({
      requestId: 'r-1',
      response: Promise.resolve({ response: { cancelled: true }, subtype: 'success' as const }),
    }));
    const session = { agentType: 'claude-code', liveInput: { sendControlRequest } } as any;

    await expect(cancelSteeredMessage(session, params)).resolves.toEqual({ status: 'cancelled' });
    expect(sendControlRequest).toHaveBeenCalledWith({
      message_uuid: 'msg-1',
      subtype: 'cancel_async_message',
    });
  });

  it('has no take-back for other runtimes or a gone session', async () => {
    await expect(cancelSteeredMessage({ agentType: 'pi' } as any, params)).resolves.toEqual({
      status: 'unsupported',
    });
    await expect(cancelSteeredMessage(undefined, params)).resolves.toEqual({
      status: 'unsupported',
    });
  });
});
