import type { Client } from '@modelcontextprotocol/client';
import { expect, it, vi } from 'vitest';

import { McpElicitationClient, McpInputRequiredError, parseMcpElicitationRequest } from './index';

it('does not hand a request to a host after the original invocation was aborted', async () => {
  const abort = new AbortController();
  const host = { request: vi.fn() };
  const client = {
    registerCapabilities: vi.fn(),
    setRequestHandler: vi.fn(),
    getProtocolEra: () => 'modern',
    callTool: async () => {
      abort.abort(new Error('deadline elapsed'));
      throw new McpInputRequiredError({
        round: 0,
        inputRequired: {
          resultType: 'input_required',
          inputRequests: {
            input: {
              method: 'elicitation/create',
              params: {
                mode: 'form',
                message: 'Input',
                requestedSchema: { type: 'object', properties: {} },
              },
            },
          },
        },
      });
    },
  } as unknown as Client;
  await expect(
    new McpElicitationClient(client, true).callToolInteractively(
      { name: 'form' },
      { signal: abort.signal },
      host,
    ),
  ).rejects.toThrow('deadline elapsed');
  expect(host.request).not.toHaveBeenCalled();
});
it('enforces the deadline even when a host does not observe cancellation', async () => {
  const client = {
    registerCapabilities: vi.fn(),
    setRequestHandler: vi.fn(),
    getProtocolEra: () => 'modern',
    callTool: async () => {
      throw new McpInputRequiredError({
        round: 0,
        inputRequired: {
          resultType: 'input_required',
          inputRequests: {
            input: {
              method: 'elicitation/create',
              params: {
                mode: 'form',
                message: 'Input',
                requestedSchema: { type: 'object', properties: {} },
              },
            },
          },
        },
      });
    },
  } as unknown as Client;
  await expect(
    new McpElicitationClient(client, true).callToolInteractively(
      { name: 'form' },
      { timeout: 20 },
      { request: async () => new Promise(() => {}) },
    ),
  ).rejects.toThrow();
});

it('uses the modern URL wire schema without requiring a legacy elicitationId', async () => {
  const request = {
    mode: 'url',
    url: 'https://example.com/confirm',
    message: 'Confirm the external flow',
  };
  await expect(parseMcpElicitationRequest(request, true)).resolves.toMatchObject(request);
  await expect(parseMcpElicitationRequest(request, false)).rejects.toThrow('legacy');
  await expect(
    parseMcpElicitationRequest({ ...request, elicitationId: 'legacy-url' }, false),
  ).resolves.toMatchObject({ elicitationId: 'legacy-url' });
});

it('declares no elicitation capability on a connection without an installed host', () => {
  const client = { registerCapabilities: vi.fn(), setRequestHandler: vi.fn() } as unknown as Client;
  new McpElicitationClient(client);
  expect(client.registerCapabilities).not.toHaveBeenCalled();
  expect(client.setRequestHandler).not.toHaveBeenCalled();
  new McpElicitationClient(client, true);
  expect(client.registerCapabilities).toHaveBeenCalledExactlyOnceWith({
    elicitation: { form: {}, url: {} },
  });
});

it('answers a pending legacy question with cancel when its call is cancelled', async () => {
  let handler!: (request: unknown, context: unknown) => Promise<unknown>;
  let startCall!: () => void;
  const started = new Promise<void>((resolve) => {
    startCall = resolve;
  });
  const client = {
    registerCapabilities: vi.fn(),
    setRequestHandler: (_method: string, fn: typeof handler) => {
      handler = fn;
    },
    getProtocolEra: () => 'legacy',
    callTool: (_params: unknown, options: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        startCall();
        options.signal.addEventListener('abort', () => reject(options.signal.reason));
      }),
    close: vi.fn(),
  } as unknown as Client;
  const elicitation = new McpElicitationClient(client, true);
  const abort = new AbortController();
  let asked!: () => void;
  const questionShown = new Promise<void>((resolve) => {
    asked = resolve;
  });
  const call = elicitation.callTool(
    { name: 'form' },
    { signal: abort.signal, timeout: 60_000 },
    {
      request: () => {
        asked();
        return new Promise(() => {});
      },
    },
  );
  call.catch(() => {});
  await started;
  const answer = handler(
    {
      params: {
        mode: 'form',
        message: 'Run the dangerous thing?',
        requestedSchema: { type: 'object', properties: {} },
      },
    },
    { mcpReq: { signal: new AbortController().signal } },
  );
  await questionShown;
  abort.abort(new Error('tool call cancelled'));
  await expect(answer).resolves.toEqual({ action: 'cancel' });
  await expect(call).rejects.toThrow();
});
