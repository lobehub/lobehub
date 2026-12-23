// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';

import { create } from '@bufbuild/protobuf';
import { ModelRuntime } from '@lobechat/model-runtime';
import { describe, expect, it, vi } from 'vitest';

import {
  ModelMessageSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { carryMessage } from './historyMessages';
import { evidenceFor } from './modelEvidence';
import { comparePrefix, releasePrefix, rememberPrefix } from './modelInput';

const make = (provider: string, model: string, id: string) => {
  const plan = create(PlanSchema, {
    tracePolicy: 'full',
    generation: 1n,
    route: { model, provider, routeRef: 'first', authorizationRef: 'scope' },
  });
  const input = create(StreamModelRequestSchema, {
    turnId: id,
    epoch: 1n,
    plan,
    model,
    provider,
    planDigest: 'a',
    messages: [{ role: 'user', content: '中文🙂A' }],
  });
  const owner = { plan } as Parameters<typeof comparePrefix>[1];
  return { plan, input, owner };
};

describe('normalized and serialized input evidence', () => {
  it.each([
    ['openai', 'gpt-4o', 'messages'],
    ['openai', 'gpt-5', 'input'],
    ['anthropic', 'claude-sonnet-4', 'messages'],
  ] as const)('measures the %s %s SDK body received locally', async (provider, model, field) => {
    const received: Buffer[] = [];
    const server = createServer(async (req, res) => {
      const body: Buffer[] = [];
      for await (const chunk of req) body.push(chunk);
      received.push(Buffer.concat(body));
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'fixture' } }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('local socket unavailable');
    const fixture = 'fixture-header';
    const baseURL = 'http://127.0.0.1:' + address.port;
    try {
      const { input, owner } = make(provider, model, 'wire-' + model);
      async function attempt(q: typeof input) {
        const comparison = comparePrefix(q, owner)!;
        const runtime = ModelRuntime.createProviderRuntime(provider, {
          apiKey: fixture,
          baseURL,
          fetch: comparison.fetch,
          maxRetries: 0,
        });
        const messages = [{ role: 'user' as const, content: q.messages[0].content }];
        const diagnostics = {};
        await runtime.chat!(
          {
            model,
            messages,
            stream: true,
            ...(field === 'input' && { apiMode: 'responses' as const }),
          },
          { diagnostics },
        ).catch(() => {});
        const evidence = evidenceFor({
          called: true,
          comparison,
          digest: q.planDigest,
          diagnostics,
          output: false,
          payload: { model, messages },
          route: 'first',
          trace: true,
        });
        const mapping = JSON.parse(evidence.mappingJson);
        expect(mapping.encodedBytesKnown).toBe(true);
        expect(
          [baseURL, fixture, q.messages[0].content].some((s) => evidence.mappingJson.includes(s)),
        ).toBe(false);
        expect(Number(evidence.encodedBytes)).toBe(received.at(-1)?.length);
        expect(Array.isArray(JSON.parse(received.at(-1)!.toString('utf8'))[field])).toBe(true);
        rememberPrefix(q, owner, evidence.projectionCursor, comparison.sample);
        return mapping.prefix;
      }
      const cold = await attempt(input);
      expect(cold).toMatchObject({ baseline: 'cold', wire: { status: 'measured' } });
      expect(cold.wire.commonBytes).toBeUndefined();
      const next = {
        ...input,
        planDigest: 'b',
        messages: [create(ModelMessageSchema, { role: 'user', content: '中文🙂B' })],
      };
      const warm = await attempt(next);
      expect(received).toHaveLength(2);
      let common = 0;
      while (common < received[0].length && received[0][common] === received[1][common]) common++;
      expect(warm).toMatchObject({
        baseline: 'warm',
        previousDigest: 'a',
        normalized: { firstChanged: 'messages[0].content' },
        wire: { status: 'measured', commonBytes: common, firstChanged: field },
      });
      expect(warm.segments.history).not.toEqual(cold.segments.history);
      releasePrefix(input);
      expect(comparePrefix(input, owner)?.report().baseline).toBe('cold');
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('reports hidden or unavailable measurements separately and never carries a sample over authority or epoch changes', () => {
    const { input, plan, owner } = make('example', 'same', 'non-native');
    const sample = comparePrefix(input, owner)!;
    expect(sample.fetch).toBeUndefined();
    expect(sample.report().wire).toMatchObject({ status: 'unavailable' });
    expect(sample.report().wire.bytes).toBeUndefined();
    rememberPrefix(input, owner, undefined, sample.sample);
    expect(
      comparePrefix({ ...input, systemRole: 'new' }, owner)?.report().normalized?.firstChanged,
    ).toBe('system');
    expect(comparePrefix({ ...input, epoch: 2n }, owner)?.report().baseline).toBe('cold');
    plan.route!.authorizationRef = 'new';
    expect(comparePrefix(input, owner)?.report().baseline).toBe('scope_changed');
    plan.tracePolicy = 'off';
    expect(comparePrefix(input, owner)).toBeUndefined();
    releasePrefix(input);
  });

  it('retains no ambiguous or oversized body and never reports an arbitrary wire key', async () => {
    const { input, owner } = make('openai', 'gpt-4o', 'limits');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response()),
    );
    try {
      const send = (value: ReturnType<typeof comparePrefix>, body: string) =>
        value!.fetch!('fixture', { method: 'POST', body });
      const first = comparePrefix(input, owner)!;
      const body = JSON.stringify({ messages: ['"user":"value"'], hidden: 'a' });
      await send(first, body);
      rememberPrefix(input, owner, undefined, first.sample);
      const second = comparePrefix(input, owner)!;
      await send(second, body);
      expect(second.report().wire).toMatchObject({
        firstChanged: 'none',
        commonBytes: Buffer.byteLength(body),
      });
      await send(second, body);
      expect(second.report().wire).toMatchObject({
        status: 'multiple',
        commonBytes: undefined,
        bytes: undefined,
      });
      const large = comparePrefix(input, owner)!;
      await send(large, JSON.stringify({ input: 'a'.repeat(1 << 20) }));
      expect(large.report().wire).toMatchObject({ status: 'oversize', commonBytes: undefined });
      expect(large.sample.bytes).toBe(0);
      const unknown = comparePrefix(input, owner)!;
      await send(unknown, JSON.stringify({ messages: ['"user":"value"'], hidden: 'b' }));
      expect(unknown.report().wire.firstChanged).toBe('other');
      expect(JSON.stringify(unknown.report())).not.toContain('hidden');
    } finally {
      releasePrefix(input);
      vi.unstubAllGlobals();
    }
  });

  it('releases memory on idle and skips requests with pictures', () => {
    vi.useFakeTimers();
    try {
      const { input, owner } = make('openai', 'gpt-4o', 'expiry');
      const file = {
        ...input,
        messages: [
          carryMessage(
            { content: [{ image_url: { url: 'https://a/b' }, type: 'image_url' }], role: 'user' },
            'picture',
          ),
        ],
      };
      const comparison = comparePrefix(file, owner)!;
      expect(comparison.fetch).toBeUndefined();
      expect(comparison.report().wire.status).toBe('attachment');
      rememberPrefix(file, owner, undefined, comparison.sample);
      expect(comparePrefix(input, owner)?.report().baseline).toBe('warm');
      vi.advanceTimersByTime(120001);
      expect(vi.getTimerCount()).toBe(0);
      expect(comparePrefix(input, owner)?.report().baseline).toBe('cold');
    } finally {
      vi.useRealTimers();
    }
  });
});
