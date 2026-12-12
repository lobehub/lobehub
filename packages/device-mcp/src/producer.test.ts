import { fileURLToPath } from 'node:url';

import type { McpElicitationCall } from '@lobechat/mcp-elicitation/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { McpInvocationRegistry } from './invocationRegistry';
import {
  createProducerElicitationHost,
  MCP_PRODUCER_CONFLICT_MESSAGE,
  mcpInvocationFingerprint,
  type McpProducerServer,
  runProducedMcpCall,
} from './producer';
import { DeviceMcpRuntime } from './runtime';
import type { MCPClientParams } from './types';

/** A real legacy stdio server: `form` asks two questions in a row, stopping at the first non-accept. */
const params: MCPClientParams = {
  args: [
    fileURLToPath(
      new URL(
        '../../../src/libs/mcp/__tests__/fixtures/legacyElicitationStdio.mjs',
        import.meta.url,
      ),
    ),
  ],
  command: process.execPath,
  name: 'producer-fixture',
  type: 'stdio',
};

const call = (deadline = Date.now() + 20_000): McpElicitationCall => ({
  deadline,
  delegation: 'workspace-ticket',
  identity: {
    apiName: 'form',
    assistantMessageId: 'assistant',
    identifier: 'producer-fixture',
    operationId: 'op',
    toolCallId: 'call_1',
  },
  workspaceId: 'workspace',
});

const runtimes: DeviceMcpRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
});

/** The device's run of one dispatched call, as `lh connect` and desktop main run it. */
const runOnDevice = (
  invocation: McpElicitationCall,
  server: McpProducerServer,
  { cancelOn, invocations = new McpInvocationRegistry() } = {} as {
    cancelOn?: AbortSignal;
    invocations?: McpInvocationRegistry;
  },
) => {
  const runtime = new DeviceMcpRuntime({
    getMediaUrl: async (key) => key,
    uploadMedia: async () => undefined,
  });
  runtimes.push(runtime);
  return runProducedMcpCall({
    call: invocation,
    execute: () => {
      const timeoutMs = Math.max(1, invocation.deadline - Date.now());
      return runtime.runTool(params, 'form', '{}', {
        interaction: {
          host: createProducerElicitationHost(invocation, server, { cancelOn }),
          signal: AbortSignal.timeout(timeoutMs),
        },
        timeoutMs,
      });
    },
    fingerprint: mcpInvocationFingerprint(params, 'form', '{}'),
    invocations,
    producerId: 'producer',
    scope: 'https://server.test',
    server,
  });
};

const fakeServer = (
  answer: McpProducerServer['requestInput'],
  claim: Awaited<ReturnType<McpProducerServer['beginProducer']>> = {
    claimed: true,
    initiatorUserId: 'initiator',
  },
) => ({
  beginProducer: vi.fn<McpProducerServer['beginProducer']>(async () => claim),
  requestInput: vi.fn<McpProducerServer['requestInput']>(answer),
});

describe('device MCP elicitation relay', () => {
  it(
    'relays every question of a call in order and answers the server with the accepted form',
    { timeout: 20_000 },
    async () => {
      const server = fakeServer(async () => ({ action: 'accept', content: { label: 'yes' } }));
      const invocation = call();

      const result = await runOnDevice(invocation, server);

      expect(result).toMatchObject({ content: 'saved:yes', success: true });
      expect(server.beginProducer).toHaveBeenCalledWith(
        expect.objectContaining({
          deadline: invocation.deadline,
          delegation: 'workspace-ticket',
          identity: invocation.identity,
          producerId: 'producer',
        }),
        expect.any(AbortSignal),
      );
      expect(server.requestInput.mock.calls.map(([input]) => input.request.message)).toEqual([
        'Round 1',
        'Round 2',
      ]);
      expect(server.requestInput.mock.calls[0][0]).toMatchObject({
        deadline: invocation.deadline,
        delegation: 'workspace-ticket',
        identity: invocation.identity,
      });
    },
  );

  it.each(['decline', 'cancel'] as const)(
    'relays a %s answer back to the MCP server',
    { timeout: 20_000 },
    async (action) => {
      const server = fakeServer(async () => ({ action }));

      const result = await runOnDevice(call(), server);

      expect(result).toMatchObject({ content: action, success: true });
      expect(server.requestInput).toHaveBeenCalledOnce();
    },
  );

  it(
    'ends a pending question with cancel once the call is cancelled, and withdraws it from the server',
    { timeout: 20_000 },
    async () => {
      const lost = new AbortController();
      let requestSignal: AbortSignal | undefined;
      const server = fakeServer(
        (_input, signal) =>
          new Promise((_resolve, reject) => {
            requestSignal = signal;
            signal.addEventListener('abort', () => reject(signal.reason));
            // The person has not answered when the connection is lost
            lost.abort(new Error('gateway connection lost'));
          }),
      );

      const result = await runOnDevice(call(), server, { cancelOn: lost.signal });

      expect(result).toMatchObject({ content: 'cancel', success: true });
      expect(requestSignal?.aborted).toBe(true);
    },
  );

  it(
    'ends the call and withdraws its pending question when the invocation deadline passes',
    { timeout: 20_000 },
    async () => {
      const server = fakeServer(
        (_input, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
      );

      await expect(runOnDevice(call(Date.now() + 1500), server)).rejects.toThrow();
      // The request the device was waiting on was ended, so the conversation drops it
      expect(server.requestInput.mock.calls[0][1].aborted).toBe(true);
    },
  );

  it('never runs a call another producer owns', async () => {
    const server = fakeServer(async () => ({ action: 'accept' }), { claimed: false });
    const execute = vi.fn();

    await expect(
      runProducedMcpCall({
        call: call(),
        execute,
        fingerprint: 'f',
        invocations: new McpInvocationRegistry(),
        producerId: 'producer',
        scope: 'https://server.test',
        server,
      }),
    ).rejects.toThrow(MCP_PRODUCER_CONFLICT_MESSAGE);
    expect(execute).not.toHaveBeenCalled();
  });

  it('joins a redelivered call to the run under way and refuses one with other parameters', async () => {
    const server = fakeServer(async () => ({ action: 'accept' }));
    const invocations = new McpInvocationRegistry();
    let finish!: (value: { content: string; state: unknown; success: boolean }) => void;
    const execute = vi.fn(
      () =>
        new Promise<{ content: string; state: unknown; success: boolean }>((resolve) => {
          finish = resolve;
        }),
    );
    const invocation = call();
    const run = (fingerprint: string) =>
      runProducedMcpCall({
        call: invocation,
        execute,
        fingerprint,
        invocations,
        producerId: 'producer',
        scope: 'https://server.test',
        server,
      });

    const first = run('same');
    const redelivered = run('same');
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    await expect(run('changed')).rejects.toThrow('different parameters');
    finish({ content: 'ran once', state: {}, success: true });

    await expect(first).resolves.toMatchObject({ content: 'ran once' });
    await expect(redelivered).resolves.toMatchObject({ content: 'ran once' });
    expect(execute).toHaveBeenCalledOnce();
  });
});
