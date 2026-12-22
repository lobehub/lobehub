// @vitest-environment node
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { promisify } from 'node:util';

import { create } from '@bufbuild/protobuf';
import { ModelRuntime } from '@lobechat/model-runtime';
import { expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type StreamModelRequest,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import {
  initModelRuntimeFromDB,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';

import { streamModel } from './modelAdapter';
import { releasePrefix } from './modelInput';
import { toolAnchorFeature } from './modelToolChanges';
import { reply, type Scenario } from './nativeModelFixture';
import { createLoopHandlers } from './rpc';
import { TurnStore } from './turnStore';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(),
}));
vi.mock('./attempts', () => ({ finalizeAttempt: vi.fn() }));
vi.mock('./hostHooks', () => ({ notifyStep: vi.fn(async () => {}) }));

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback server');
  return 'http://127.0.0.1:' + address.port;
}

const checkout = process.env.LOOP_INTEROP_GO_DIR;

// Explicit opt-in. Run from OSS with LOOP_INTEROP_GO_DIR pointing at a trusted
// Go checkout. Install redis-server or set LOOP_TEST_REDIS_URL to a disposable
// loopback Redis. The Go fixture checks the address and isolates each deployment.
// The model adapter, Connect stream, native SDK HTTP and SSE decoders are real.
it.runIf(!!checkout)(
  'checks native proposals and directory updates through the Go worker',
  async () => {
    let request!: StreamModelRequest;
    const requests: { mode: string; count: number; iterationNo: number; delta: boolean }[] = [];
    const directories: string[] = [];
    const policies: string[] = [];
    const matrix: { route: string; iterationNo: number; wire: string }[] = [];
    const summary = () =>
      matrix.map(({ route, iterationNo, wire }) => [
        route,
        iterationNo,
        Buffer.byteLength(wire),
        wire.includes('"type":"additional_tools"'),
        wire.match(/version-\d+/g)?.sort(),
      ]);
    const upstream = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      const scenario = request.plan!.route!.routeRef;
      if (scenario.startsWith('matrix-')) {
        matrix.push({ route: scenario, iterationNo: request.iterationNo, wire: body });
        if (matrix.length === 2 && body.includes('"type":"additional_tools"')) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message: 'Unsupported parameter: additional_tools',
                code: 'unsupported_parameter',
                type: 'invalid_request_error',
              },
            }),
          );
          return;
        }
        if (matrix.length === 4 || matrix.length === 5) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              type: 'error',
              error: {
                type: 'invalid_request_error',
                code: 'context_length_exceeded',
                message: 'Input exceeds the maximum context length.',
              },
            }),
          );
          return;
        }
        return reply(res, request.provider, request.iterationNo === 4 ? 'text' : 'function', {
          name: request.iterationNo === 1 ? 'lookup' : 'read',
          ordinal: request.iterationNo,
        });
      }
      const mode = scenario.replace(/^reject_/, '');
      const changes = ['tool_addition', 'tool_search', 'additional_tools'].includes(mode);
      const material = mode === 'catalog' || mode === 'policy';
      if (mode === 'catalog') directories.push(body);
      if (mode === 'policy') policies.push(body);
      const delta = body.includes(
        '"type":"' + (mode === 'tool_search' ? 'tool_search_output' : mode) + '"',
      );
      if (changes)
        requests.push({
          mode,
          count: JSON.parse(body).tools?.length,
          iterationNo: request.iterationNo,
          delta,
        });
      if (changes && scenario.startsWith('reject_') && delta) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'Unsupported parameter: ' + mode,
              code: 'unsupported_parameter',
              type: 'invalid_request_error',
            },
          }),
        );
      } else
        reply(
          res,
          request.provider,
          request.iterationNo > 1
            ? 'text'
            : changes || material
              ? 'function'
              : (scenario as Scenario),
        );
    });
    const handlers = createLoopHandlers({} as LobeChatDatabase, {} as LoopDeployment);
    const endpoint = createServer(async (req, res) => {
      const handler = handlers.get(req.url!);
      if (!handler || req.url !== '/lobehub.loop.v1.AdapterService/StreamModel') {
        res.writeHead(404);
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const response = await handler(
        new Request('http://127.0.0.1' + req.url, {
          method: 'POST',
          headers: req.headers as Record<string, string>,
          body: Buffer.concat(chunks),
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      for await (const segment of response.body!) res.write(segment);
      res.end();
    });
    try {
      const baseURL = await listen(upstream);
      const serviceURL = await listen(endpoint);
      vi.spyOn(TurnStore.prototype, 'dispatch').mockImplementation(async (input) => {
        request = input;
        if (input.iterationNo === 1) releasePrefix(input);
        const mode = input.plan!.route!.routeRef;
        vi.stubEnv(
          'OPENAI_RESPONSES_TOOL_ANCHORING',
          mode.includes('tool_search') ? 'tool_search' : 'additional_tools',
        );
        vi.stubEnv('ANTHROPIC_ENABLE_INLINE_TOOLS', '1');
        const plan = input.plan!;
        const features = [...new Set([...plan.features, toolAnchorFeature])];
        return {
          agentId: 'agent',
          userId: 'user',
          topicId: 'topic',
          operationId: input.turnId,
          plan: { ...plan, features },
        } as Awaited<ReturnType<TurnStore['dispatch']>>;
      });
      vi.mocked(initModelRuntimeFromDB).mockImplementation(async () =>
        ModelRuntime.initializeWithProvider(request.provider, {
          apiKey: 'local-only',
          baseURL,
          maxRetries: 0,
          ...(request.provider === 'anthropic' && {
            defaultHeaders: { 'anthropic-beta': 'inline-tools-2026-09-15' },
          }),
        }),
      );
      vi.mocked(resolveProviderResponseApiMode).mockImplementation(async () =>
        request.provider === 'openai' ? 'responses' : undefined,
      );
      const { stdout } = await promisify(execFile)(
        'go',
        [
          'test',
          '-race',
          '-run',
          '^TestNativeConnectRuntime$',
          '-count=1',
          '-v',
          './internal/worker',
        ],
        {
          cwd: checkout,
          env: {
            HOME: process.env.HOME,
            NEXT_PUBLIC_DEVELOPER_DEBUG: '0',
            NEXT_PUBLIC_I18N_DEBUG: '0',
            NEXT_PUBLIC_I18N_DEBUG_BROWSER: '0',
            NEXT_PUBLIC_I18N_DEBUG_SERVER: '0',
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            LOOP_INTEROP_ADAPTER_URL: serviceURL,
            LOOP_TEST_REDIS_URL: process.env.LOOP_TEST_REDIS_URL,
          },
          timeout: 110_000,
        },
      ).catch((error: { stdout?: string; stderr?: string }) => {
        throw new Error(
          (error.stdout || error.stderr || 'Go test failed').slice(-5000) +
            ' ' +
            JSON.stringify({ matrix: summary(), requests }),
        );
      });
      expect(stdout, 'The Go interop suite requires a local Redis').not.toContain('--- SKIP:');
      expect(stdout).toContain('--- PASS: TestNativeConnectRuntime (');
      expect(summary()).toEqual([
        ['matrix-a', 1, expect.any(Number), false, ['version-7']],
        ['matrix-a', 2, expect.any(Number), true, ['version-7', 'version-8']],
        ['matrix-a', 2, expect.any(Number), false, ['version-7', 'version-8']],
        ['matrix-b', 3, expect.any(Number), false, ['version-9']],
        ['matrix-b', 3, expect.any(Number), false, ['version-9']],
        ['matrix-b', 3, expect.any(Number), false, ['version-9']],
        ['matrix-a-return', 4, expect.any(Number), false, ['version-10']],
      ]);
      for (const [i, { wire, iterationNo, route }] of matrix.entries()) {
        // Check what the SDK sent, including a strict tool pair for an
        // unfinished child and a single later notification upon its return.
        const payload = JSON.parse(wire) as {
          input?: { type?: string; call_id?: string }[];
          messages?: { content: string | { type: string; id?: string; tool_use_id?: string }[] }[];
        };
        const pairs =
          route === 'matrix-b'
            ? payload.messages?.flatMap(({ content }) =>
                typeof content === 'string'
                  ? []
                  : content
                      .filter((block) => ['tool_use', 'tool_result'].includes(block.type))
                      .map((block) => [block.type, block.id ?? block.tool_use_id]),
              )
            : payload.input
                ?.filter(
                  (entry) =>
                    entry.type === 'function_call' || entry.type === 'function_call_output',
                )
                .map((entry) => [entry.type, entry.call_id]);
        const kinds =
          route === 'matrix-b'
            ? ['tool_use', 'tool_result']
            : ['function_call', 'function_call_output'];
        expect(pairs).toEqual(
          Array.from({ length: iterationNo - 1 }, (_, n) =>
            kinds.map((kind) => [kind, 'use_' + (n + 1)]),
          ).flat(),
        );
        expect(wire.match(/late-child-42/g) ?? []).toHaveLength(iterationNo === 4 ? 1 : 0);
        expect(wire.match(/running/g) ?? []).toHaveLength(iterationNo >= 3 ? 1 : 0);
        expect(/private_response_handle|private_message|previous_response_id/.test(wire)).toBe(
          false,
        );
        if (i >= 3) {
          expect(/initial-identity|removed-rule|revoked-material/.test(wire)).toBe(false);
          expect(wire.match(/current-identity/g)).toHaveLength(1);
        }
        if (i === 4 || i === 5)
          expect(Buffer.byteLength(wire)).toBeLessThan(Buffer.byteLength(matrix[i - 1].wire));
      }
      expect(directories).toHaveLength(4);
      expect(policies).toHaveLength(4);
      for (const offset of [0, 2]) {
        expect(directories[offset]).toContain('guide-a.md');
        expect(directories[offset]).not.toContain('guide-b.md');
        const refreshed = directories[offset + 1];
        expect(refreshed.match(/guide-a\.md/g)).toHaveLength(1);
        expect(refreshed.match(/guide-b\.md/g)).toHaveLength(1);
        const result = refreshed.search(/tool_result|function_call_output/);
        expect(result).toBeGreaterThan(0);
        expect(refreshed.indexOf('guide-b.md')).toBeGreaterThan(result);
        expect(policies[offset]).toContain('identity-v4');
        expect(policies[offset]).toContain('old-rule');
        expect(policies[offset + 1]).toContain('identity-v5');
        expect(policies[offset + 1]).not.toMatch(/old-rule|identity-v4|guide-a\.md/);
      }
      for (const mode of ['additional_tools', 'tool_search', 'tool_addition']) {
        const iterations = requests
          .filter((r) => r.mode === mode)
          .map((r) => [r.iterationNo, r.count, r.delta]);
        expect(iterations).toEqual([
          [1, 1, false],
          [2, 1, true],
          [1, 1, false],
          [2, 1, true],
          [2, 2, false],
        ]);
      }
    } finally {
      if (request) releasePrefix(request);
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      for (const server of [endpoint, upstream]) {
        server.closeAllConnections();
        server.close();
      }
    }
  },
  120_000,
);

it.runIf(!!checkout)(
  'closes a real SDK connection that reports stop and usage without EOF',
  async () => {
    let calls = 0;
    const closed = Promise.withResolvers<void>();
    const upstream = createServer((req, res) => {
      req.resume();
      calls++;
      res.once('close', () => closed.resolve());
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (frame: object) => {
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'test',
              object: 'chat.completion.chunk',
              created: 1,
              model: 'gpt-4o-mini',
              ...frame,
            }) +
            '\n\n',
        );
      };
      send({ choices: [{ index: 0, delta: { content: 'prefix' }, finish_reason: null }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      send({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } });
      // Keep the response open. The adapter owns termination and cleanup.
    });
    try {
      const baseURL = await listen(upstream);
      const request = create(StreamModelRequestSchema, {
        attemptId: 'stream',
        model: 'gpt-4o-mini',
        provider: 'openai',
        turnId: 'turn',
        messages: [{ role: 'user', content: 'question' }],
      });
      const store = {
        dispatch: async () => ({
          agentId: 'agent',
          operationId: 'turn',
          topicId: 'topic',
          userId: 'user',
        }),
      } as unknown as TurnStore;
      vi.mocked(initModelRuntimeFromDB).mockImplementationOnce(async () =>
        ModelRuntime.initializeWithProvider('openai', {
          apiKey: 'local-only',
          baseURL,
          maxRetries: 0,
        }),
      );
      vi.mocked(resolveProviderResponseApiMode).mockResolvedValueOnce('chatCompletion');
      const limit = AbortSignal.timeout(12_000);
      const frames = await Array.fromAsync(
        streamModel({} as LobeChatDatabase, store, request, limit),
      );
      expect(frames[0].textDelta).toBe('prefix');
      expect(frames.at(-1)).toMatchObject({
        complete: true,
        finishReason: 'error',
        evidence: { errorClass: 'model_tail_timeout', disposition: 'unknown' },
        usage: { inputTokens: 8n, outputTokens: 2n, totalTokens: 10n },
      });
      await closed.promise;
      expect(limit.aborted).toBe(false);
      expect(calls).toBe(1);
    } finally {
      upstream.closeAllConnections();
      upstream.close();
    }
  },
  15_000,
);
