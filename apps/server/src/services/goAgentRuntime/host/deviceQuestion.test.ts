// @vitest-environment node
import type { McpElicitationHost, McpElicitationRequest } from '@lobechat/mcp-elicitation/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type HostStore, memoryStore } from '@/server/services/redis/agentRuntimeHost';

import { askFromDevice, claimDeviceCall, withDeviceQuestions } from './deviceQuestion';

const call = () => ({
  deadline: Date.now() + 10_000,
  identity: {
    apiName: 'form',
    assistantMessageId: 'assistant',
    identifier: 'asker',
    operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
    toolCallId: 'call_1',
    toolMessageId: 'tool',
  },
  userId: 'user',
});
const question = { request: { message: 'Who?' } as McpElicitationRequest };
const never = new AbortController().signal;

let store: HostStore;
beforeEach(() => {
  store = memoryStore();
});
/** Runs the call until `work` is over. The user answers with `request`. */
const during = <T>(
  work: () => Promise<T>,
  request: McpElicitationHost['request'],
  stop: AbortSignal = never,
) => withDeviceQuestions(store, call(), { request }, stop, work);
const untilAborted: McpElicitationHost['request'] = (_, { signal }) =>
  new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve({ action: 'cancel' }));
  });

describe('questions from a device', () => {
  it('hands each answer to the question it belongs to', async () => {
    const request = vi
      .fn<McpElicitationHost['request']>()
      .mockResolvedValueOnce({ action: 'accept', content: { name: 'Ann' } })
      .mockResolvedValueOnce({ action: 'decline' });
    const answers = await during(
      async () => [
        await askFromDevice(store, call(), question, never),
        await askFromDevice(store, call(), question, never),
      ],
      request,
    );
    expect(answers).toEqual([
      { action: 'accept', content: { name: 'Ann' } },
      { action: 'decline' },
    ]);
  });

  it('belong to a call that runs, of the same user and tool', async () => {
    const ask = (changes: object) =>
      askFromDevice(store, { ...call(), ...changes }, question, never);
    const claim = () => claimDeviceCall(store, call(), 'device', 'arguments');
    const refused = 'does not belong to this conversation';
    await during(async () => {
      await expect(ask({ userId: 'other' })).rejects.toThrow(refused);
      await expect(ask({ workspaceId: 'other' })).rejects.toThrow(refused);
      const identity = { ...call().identity, apiName: 'other' };
      await expect(ask({ identity })).rejects.toThrow(refused);
    }, untilAborted);
    await expect(ask({})).rejects.toThrow(refused);
    await expect(claim()).rejects.toThrow(refused);
  });

  it('come from the one process that took the call', async () => {
    await during(async () => {
      expect(await claimDeviceCall(store, call(), 'device', 'arguments')).toBe(true);
      expect(await claimDeviceCall(store, call(), 'device', 'arguments')).toBe(true);
      expect(await claimDeviceCall(store, call(), 'device', 'others')).toBe(false);
      expect(await claimDeviceCall(store, call(), 'another', 'arguments')).toBe(false);
    }, untilAborted);
  });

  it('are taken back when the device stops waiting, and the next one is asked', async () => {
    const request = vi
      .fn(untilAborted)
      .mockImplementationOnce(untilAborted)
      .mockResolvedValueOnce({ action: 'accept' });
    await during(async () => {
      const gone = AbortSignal.timeout(700);
      expect(await askFromDevice(store, call(), question, gone)).toEqual({ action: 'cancel' });
      expect(await askFromDevice(store, call(), question, never)).toEqual({ action: 'accept' });
    }, request);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('are cancelled when the turn is stopped, though the device still runs', async () => {
    const stop = AbortSignal.timeout(700);
    await during(
      async () => {
        const asked = await askFromDevice(store, call(), question, never);
        expect(asked).toEqual({ action: 'cancel' });
        await expect(askFromDevice(store, call(), question, never)).rejects.toThrow();
      },
      untilAborted,
      stop,
    );
  });
});
