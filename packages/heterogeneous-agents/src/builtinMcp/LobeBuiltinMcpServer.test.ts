import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AskUserBridge } from '../askUser/AskUserBridge';
import { ASK_USER_TOOL_NAME } from '../askUser/constants';
import { CallerToolBridge } from './CallerToolBridge';
import { LobeBuiltinMcpServer } from './LobeBuiltinMcpServer';

let server: LobeBuiltinMcpServer;

afterEach(async () => {
  await server?.stop();
});

describe('LobeBuiltinMcpServer', () => {
  it('routes extra tools to the operation selected by the session URL', async () => {
    const handler = vi.fn(async (operationId: string, args: Record<string, unknown>) => ({
      content: [{ type: 'text' as const, text: `${operationId}:${args.value}` }],
    }));
    server = new LobeBuiltinMcpServer({
      extraTools: [
        {
          name: 'echo_operation',
          description: 'echo',
          inputSchema: { value: z.string() },
          handler,
        },
      ],
    });
    await server.start();
    server.registerOperation('op-extra');
    const client = await connectClient(server.urlForOperation('op-extra'));
    try {
      expect(
        await client.callTool({ name: 'echo_operation', arguments: { value: 'hello' } }),
      ).toMatchObject({ content: [{ text: 'op-extra:hello' }] });
    } finally {
      await client.close();
    }
  });

  describe('caller tools', () => {
    const cadStep = {
      description: 'Run one CAD step.',
      name: 'cad_step',
      parameters: {
        properties: { op: { type: 'string' } },
        required: ['op'],
        type: 'object',
      },
    };
    const extraTool = {
      description: 'echo',
      handler: async () => ({ content: [{ text: 'x', type: 'text' as const }] }),
      inputSchema: { value: z.string() },
      name: 'echo_operation',
    };

    const setup = async (builtinTools?: 'default' | 'none') => {
      server = new LobeBuiltinMcpServer({ extraTools: [extraTool] });
      await server.start();
      const events: Array<{ data: any; type: string }> = [];
      const callerBridge = new CallerToolBridge('op-ct', { emit: (event) => events.push(event) });
      server.registerOperation('op-ct', undefined, {
        builtinTools,
        callerToolBridge: callerBridge,
        callerTools: [cadStep],
      });
      server.registerOperation('op-plain');
      return { callerBridge, events };
    };

    it('lists the operation caller tools next to the built-in ones', async () => {
      await setup();
      const client = await connectClient(server.urlForOperation('op-ct'));
      const plain = await connectClient(server.urlForOperation('op-plain'));
      try {
        const names = (await client.listTools()).tools.map((t) => t.name).sort();
        expect(names).toEqual([ASK_USER_TOOL_NAME, 'cad_step', 'echo_operation']);
        const tool = (await client.listTools()).tools.find((t) => t.name === 'cad_step');
        expect(tool?.inputSchema).toMatchObject({ required: ['op'] });
        const plainNames = (await plain.listTools()).tools.map((t) => t.name);
        expect(plainNames).not.toContain('cad_step');
      } finally {
        await client.close();
        await plain.close();
      }
    });

    it('lists only the caller tools when built-in tools are off', async () => {
      await setup('none');
      const client = await connectClient(server.urlForOperation('op-ct'));
      try {
        expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['cad_step']);
      } finally {
        await client.close();
      }
    });

    it('blocks a call until the caller answers and returns its result', async () => {
      const { callerBridge, events } = await setup();
      const client = await connectClient(server.urlForOperation('op-ct'));
      try {
        const call = client.callTool({ arguments: { op: 'extrude' }, name: 'cad_step' });
        await vi.waitFor(() => expect(events).toHaveLength(1));
        expect(events[0]).toMatchObject({
          data: { arguments: '{"op":"extrude"}', name: 'cad_step' },
          type: 'caller_tool_request',
        });
        callerBridge.resolve(events[0].data.toolCallId, { output: 'extruded' });
        await expect(call).resolves.toMatchObject({
          content: [{ text: 'extruded', type: 'text' }],
        });
      } finally {
        await client.close();
      }
    });

    it('rejects arguments that break the caller schema without asking the caller', async () => {
      const { events } = await setup();
      const client = await connectClient(server.urlForOperation('op-ct'));
      try {
        const result = await client.callTool({ arguments: { op: 3 }, name: 'cad_step' });
        expect(result.isError).toBe(true);
        expect(events).toEqual([]);
      } finally {
        await client.close();
      }
    });
  });

  it('rejects a request without a session or initialize with HTTP 400', async () => {
    server = new LobeBuiltinMcpServer();
    await server.start();
    const response = await fetch(server.url);
    expect(response.status).toBe(400);
  });

  describe('lifecycle', () => {
    it('starts on port=0 (auto-assigned), exposes a localhost URL, stops cleanly', async () => {
      server = new LobeBuiltinMcpServer();
      const { port, url } = await server.start();
      expect(port).toBeGreaterThan(0);
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

      await server.stop();
      // After stop, calling .url throws — server is no longer listening.
      expect(() => server.url).toThrow();
    });

    it('start() is idempotent', async () => {
      server = new LobeBuiltinMcpServer();
      const a = await server.start();
      const b = await server.start();
      expect(a.port).toBe(b.port);
    });
  });

  describe('per-op routing', () => {
    it('hasOperation / operationCount track register / unregister', async () => {
      server = new LobeBuiltinMcpServer();
      await server.start();

      expect(server.operationCount).toBe(0);
      const bridge1 = server.registerOperation('op-1');
      const bridge2 = server.registerOperation('op-2');
      expect(server.operationCount).toBe(2);
      expect(server.hasOperation('op-1')).toBe(true);
      expect(server.hasOperation('op-3')).toBe(false);
      expect(bridge1).toBeInstanceOf(AskUserBridge);
      expect(bridge2).toBeInstanceOf(AskUserBridge);
      expect(bridge1).not.toBe(bridge2);

      server.unregisterOperation('op-1');
      expect(server.operationCount).toBe(1);
      expect(server.hasOperation('op-1')).toBe(false);
    });

    it('rejects double-registering the same op id', async () => {
      server = new LobeBuiltinMcpServer();
      await server.start();
      server.registerOperation('op-1');
      expect(() => server.registerOperation('op-1')).toThrow(/already registered/);
    });

    it('urlForOperation appends ?op=<id> to the base url', async () => {
      server = new LobeBuiltinMcpServer();
      await server.start();
      server.registerOperation('op-7');
      const url = server.urlForOperation('op-7');
      expect(url).toContain('/mcp');
      expect(new URL(url).searchParams.get('op')).toBe('op-7');
    });

    it('unregisterOperation cancels pending bridges', async () => {
      server = new LobeBuiltinMcpServer();
      await server.start();
      const bridge = server.registerOperation('op-1');

      const pending = bridge.pending({ arguments: { questions: [{ q: 'foo' }] } });
      // Drain the request event so the iterator's queue doesn't deadlock.
      void bridge.events()[Symbol.asyncIterator]().next();

      server.unregisterOperation('op-1');
      const answer = await pending;
      expect(answer).toEqual({ cancelReason: 'session_ended', cancelled: true });
    });

    it('publishes the canonical mcp__lobe_cc__ask_user_question tool', async () => {
      server = new LobeBuiltinMcpServer();
      await server.start();
      server.registerOperation('probe-op');

      const client = await connectClient(server.urlForOperation('probe-op'));
      try {
        const list = await client.listTools();
        expect(list.tools).toHaveLength(1);
        expect(list.tools[0].name).toBe(ASK_USER_TOOL_NAME);
      } finally {
        await client.close();
      }
    });
  });

  describe('end-to-end tool call', () => {
    it('routes a tools/call to the right per-op bridge and returns the user answer', async () => {
      server = new LobeBuiltinMcpServer({ pendingTimeoutMs: 30_000, progressIntervalMs: 5 });
      await server.start();
      const bridge = server.registerOperation('op-A');

      // Producer-side: when an intervention_request shows up on bridge.events,
      // resolve it with a fake user answer.
      let interventionRequestSeen: any;
      const producerLoop = (async () => {
        for await (const e of bridge.events()) {
          if (e.type === 'agent_intervention_request') {
            interventionRequestSeen = e;
            await new Promise((resolve) => setTimeout(resolve, 30));
            bridge.resolve(e.data.toolCallId, {
              result: { 'What color do you want?': 'Red' },
            });
            break;
          }
        }
      })();

      // Client-side: behave like CC — initialize, list, call.
      const client = await connectClient(server.urlForOperation('op-A'));
      try {
        const list = await client.listTools();
        expect(list.tools[0].name).toBe(ASK_USER_TOOL_NAME);

        const onprogress = vi.fn();
        const callResult = (await client.callTool(
          {
            _meta: { 'claudecode/toolUseId': 'tu_1', 'progressToken': 1 },
            arguments: {
              questions: [
                {
                  header: 'Color',
                  options: [
                    { description: 'Red color', label: 'Red' },
                    { description: 'Blue color', label: 'Blue' },
                  ],
                  question: 'What color do you want?',
                },
              ],
            },
            name: ASK_USER_TOOL_NAME,
          },
          { onprogress },
        )) as { content: Array<{ text: string; type: string }>; isError?: boolean };

        expect.soft(onprogress).toHaveBeenCalled();
        expect(callResult.isError).toBeFalsy();
        expect(callResult.content[0].text).toContain('User answers');
        expect(callResult.content[0].text).toContain('What color do you want?: Red');
      } finally {
        await client.close();
      }

      await producerLoop;
      expect(interventionRequestSeen).toBeDefined();
      expect(interventionRequestSeen.operationId).toBe('op-A');
      expect(interventionRequestSeen.data.identifier).toBe('claude-code');
      expect(interventionRequestSeen.data.apiName).toBe('askUserQuestion');
      expect(interventionRequestSeen.data.toolCallId).toBe('tu_1');
    });

    it('returns an isError tool result when the user cancels', async () => {
      server = new LobeBuiltinMcpServer({ pendingTimeoutMs: 30_000, progressIntervalMs: 1000 });
      await server.start();
      const bridge = server.registerOperation('op-cancel');

      const producerLoop = (async () => {
        for await (const e of bridge.events()) {
          if (e.type === 'agent_intervention_request') {
            bridge.resolve(e.data.toolCallId, { cancelled: true, cancelReason: 'user_cancelled' });
            break;
          }
        }
      })();

      const client = await connectClient(server.urlForOperation('op-cancel'));
      try {
        const callResult = (await client.callTool({
          arguments: {
            questions: [
              {
                header: 'X',
                options: [
                  { description: 'a', label: 'A' },
                  { description: 'b', label: 'B' },
                ],
                question: 'pick',
              },
            ],
          },
          name: ASK_USER_TOOL_NAME,
        })) as { content: Array<{ text: string; type: string }>; isError?: boolean };

        expect(callResult.isError).toBe(true);
        expect(callResult.content[0].text.toLowerCase()).toContain('cancel');
      } finally {
        await client.close();
      }
      await producerLoop;
    });

    /**
     * Regression: a single shared `NodeStreamableHTTPServerTransport` rejects the
     * second `initialize` with `Server already initialized`, breaking every
     * op after the first. Ensures we mint one transport+McpServer per session.
     */
    it('handles sequential ops on independent sessions', async () => {
      server = new LobeBuiltinMcpServer({ pendingTimeoutMs: 30_000, progressIntervalMs: 1000 });
      await server.start();

      for (const opId of ['op-seq-1', 'op-seq-2', 'op-seq-3']) {
        const bridge = server.registerOperation(opId);
        const producerLoop = (async () => {
          for await (const e of bridge.events()) {
            if (e.type === 'agent_intervention_request') {
              bridge.resolve(e.data.toolCallId, { result: { pick: 'A' } });
              break;
            }
          }
        })();

        const client = await connectClient(server.urlForOperation(opId));
        try {
          const callResult = (await client.callTool({
            arguments: {
              questions: [
                {
                  header: opId,
                  options: [
                    { description: 'a', label: 'A' },
                    { description: 'b', label: 'B' },
                  ],
                  question: 'pick',
                },
              ],
            },
            name: ASK_USER_TOOL_NAME,
          })) as { content: Array<{ text: string }>; isError?: boolean };

          expect(callResult.isError).toBeFalsy();
          expect(callResult.content[0].text).toContain('pick: A');
        } finally {
          await client.close();
        }
        await producerLoop;
        server.unregisterOperation(opId);
      }
    });
  });
});

const connectClient = async (url: string): Promise<Client> => {
  const transport = new StreamableHTTPClientTransport(new URL(url));
  const client = new Client({ name: 'unit-test', version: '0' }, { capabilities: {} });
  await client.connect(transport);
  return client;
};
