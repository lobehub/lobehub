import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { describe, expect, it, vi } from 'vitest';

import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import {
  MaterialSchema,
  PlanSchema,
  ProjectionCursorSchema,
  RouteSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';

import {
  type AttemptBoundary,
  classifyFailure,
  evidenceFor,
  UnsupportedFeature,
} from './modelEvidence';
import { evidencePrefix, expandPrefix, payloadFor, rememberPrefix } from './modelInput';
import { capabilitiesFor } from './modelRoute';

const fixture = () => {
  const plan = create(PlanSchema, {
    route: { model: 'a', provider: 'b', capabilities: ['text', 'tools'], routeRef: 'original' },
    tools: [
      { name: 'read', description: 'read safely', version: 2n, schemaJson: '{"type":"object"}' },
      { name: 'write', version: 1n, schemaJson: '{}' },
    ],
  });
  const input = create(StreamModelRequestSchema, {
    model: 'a',
    provider: 'b',
    planDigest: 'old',
    epoch: 1n,
    turnId: 'turn',
    messages: [{ role: 'user', content: 'first' }],
    plan: {
      tools: [
        { name: 'read', description: 'replacement', version: 2n, schemaJson: '{"ignored":true}' },
      ],
    },
  });
  const owner = {
    agentId: 'agent',
    topicId: 'topic',
    operationId: 'turn',
    hasHooks: undefined,
    userId: 'user',
    deploymentId: 'deploy',
    workspaceId: undefined,
    plan,
    trigger: undefined,
    agentShare: undefined,
  };
  return { owner, input };
};

describe('frozen provider requests', () => {
  it('bounds the provider with the host reservation even when the worker requests a larger window', async () => {
    const { owner, input } = fixture();
    const route = owner.plan.route!;
    route.reservedOutput = 1024n;
    route.optionsJson = JSON.stringify({ temperature: 0.3 });
    input.plan!.route = create(RouteSchema, { reservedOutput: 64_000n, optionsJson: '{}' });
    const payload = await payloadFor(owner, input);
    expect(payload.max_tokens).toBe(1024);
    expect(payload.temperature).toBeUndefined();
    // Defaults belong to the resolved model. Do not turn a default into
    // a user preference that would carry over on a subsequent route switch.
    expect(JSON.parse(route.optionsJson)).toEqual({ temperature: 0.3 });
    input.plan!.route.optionsJson = JSON.stringify({ max_tokens: 65_536 });
    await expect(payloadFor(owner, input)).rejects.toMatchObject({
      code: Code.InvalidArgument,
    });
  });

  it('preserves explicit smaller limits and older routes without reservations', async () => {
    const { owner, input } = fixture();
    expect((await payloadFor(owner, input)).max_tokens).toBeUndefined();
    owner.plan.route!.reservedOutput = 4096n;
    owner.plan.route!.optionsJson = JSON.stringify({ max_tokens: 64 });
    expect((await payloadFor(owner, input)).max_tokens).toBe(64);
  });

  it.each(['tool', 'user'])(
    'renders %s result images with the legacy media processor',
    async (role) => {
      const { owner, input } = fixture();
      const url = 'https://localhost.invalid/tool.png';
      const pending = role === 'user' ? 'Tool update for read (c1): ' : '';
      const text = pending + 'text';
      input.messages = create(StreamModelRequestSchema, {
        messages: [
          {
            role,
            content: text + ' ![](' + url + ')',
            id: 'msg_result',
            toolCallId: role === 'tool' ? 'c1' : undefined,
            parts: [{ kind: 'tool-image', text: JSON.stringify({ url, mediaType: 'image/png' }) }],
          },
        ],
      }).messages;
      const plain = (await payloadFor(owner, input)).messages[0];
      expect(plain.content).toEqual(
        expect.stringContaining(
          text + '\n\n[image omitted: native vision is not supported. Media ref: msg_',
        ),
      );
      expect(plain.content).not.toContain(url);
      owner.plan.route!.capabilities.push('image');
      const vision = (await payloadFor(owner, input)).messages[0];
      expect(vision.role).toBe(role);
      expect(vision.content).toEqual([
        { type: 'text', text },
        { type: 'image_url', image_url: { url, detail: 'auto' } },
      ]);
      if (role === 'tool') expect(vision.tool_call_id).toBe('c1');
    },
  );

  it('never copies inline image bytes or unsupported SVG into text on downgrade', async () => {
    const { owner, input } = fixture();
    input.messages = create(StreamModelRequestSchema, {
      messages: [
        {
          role: 'tool',
          id: 'msg_example',
          toolCallId: 'c1',
          content: '',
          parts: [
            {
              kind: 'tool-image',
              text: JSON.stringify({
                url: 'data:image/svg+xml;base64,QUJD',
                mediaType: 'image/svg+xml',
              }),
            },
          ],
        },
      ],
    }).messages;
    for (const vision of [false, true]) {
      if (vision) owner.plan.route!.capabilities.push('image');
      const result = (await payloadFor(owner, input)).messages[0];
      expect(result.content).toEqual(
        expect.stringContaining(
          vision ? 'image/svg+xml is not a supported' : 'native vision is not supported',
        ),
      );
      expect(result.content).not.toContain('QUJD');
    }
  });

  it('uses the selected subset and the trusted definitions', async () => {
    const { owner, input } = fixture();
    expect((await payloadFor(owner, input)).tools).toEqual([
      {
        type: 'function',
        function: { name: 'read', description: 'read safely', parameters: { type: 'object' } },
      },
    ]);
    input.plan!.tools[0].version = 7n;
    await expect(payloadFor(owner, input)).rejects.toMatchObject({
      code: Code.InvalidArgument,
    });
    input.plan!.tools[0].version = 2n;
    input.plan!.tools.push(input.plan!.tools[0]);
    await expect(payloadFor(owner, input)).rejects.toMatchObject({
      code: Code.InvalidArgument,
    });
    input.plan!.tools = [];
    expect((await payloadFor(owner, input)).tools).toBeUndefined();
    input.plan!.tools = owner.plan.tools;
    owner.plan.route!.capabilities = ['text'];
    await expect(payloadFor(owner, input)).rejects.toBeInstanceOf(UnsupportedFeature);
  });

  it('never replays a signature from another route', async () => {
    const { owner, input } = fixture();
    input.messages[0].role = 'assistant';
    input.messages[0].reasoning = 'reason';
    input.messages[0].signature = 'signed';
    input.messages[0].provider = input.provider;
    input.messages[0].routeRef = 'another';
    owner.plan.route!.capabilities.push('signatures', 'reasoning');
    expect((await payloadFor(owner, input)).messages[0].reasoning).toBeUndefined();
    input.messages[0].routeRef = owner.plan.route!.routeRef;
    expect((await payloadFor(owner, input)).messages[0].reasoning?.signature).toBe('signed');
    input.messages[0].role = 'user';
    expect((await payloadFor(owner, input)).messages[0].reasoning).toBeUndefined();
  });

  it('projects a signature without private reasoning when only signatures are enabled', async () => {
    const { owner, input } = fixture();
    owner.plan.route!.capabilities.push('signatures');
    Object.assign(input.messages[0], {
      provider: input.provider,
      reasoning: 'hidden',
      role: 'assistant',
      routeRef: 'original',
      signature: 'bound',
    });
    const payload = await payloadFor(owner, input);
    expect(payload.messages[0].reasoning?.signature).toBe('bound');
    expect(JSON.stringify(payload)).not.toContain('hidden');
  });

  it('drops optional material from another route and blocks required or incomplete bindings', async () => {
    const { owner, input } = fixture();
    const material = create(MaterialSchema, {
      provider: input.provider,
      routeRef: 'other',
      text: 'private-part',
    });
    input.messages[0].parts.push(material);
    input.messages[0].content = '';
    const projected = await payloadFor(owner, input);
    expect(JSON.stringify(projected)).not.toContain('private-part');
    expect(projected.messages[0].content).toEqual([
      { type: 'text', text: '[Historical attachment unavailable on this route]' },
    ]);
    material.required = true;
    await expect(payloadFor(owner, input)).rejects.toThrow();
    material.routeRef = '';
    await expect(payloadFor(owner, input)).rejects.toThrow();
    material.routeRef = 'original';
    expect(JSON.stringify(await payloadFor(owner, input))).toContain('private-part');
  });

  it('preserves explicit negatives and never invents abilities for a custom endpoint', () => {
    expect(capabilitiesFor('custom', 'a', {})).toEqual(['text']);
    expect(
      capabilitiesFor('custom', 'a', { vision: false }, { vision: true, functionCall: true }),
    ).toEqual(['text']);
    expect(
      capabilitiesFor(
        'google',
        'gemini-3',
        {},
        {
          vision: true,
          functionCall: true,
          files: true,
          audio: true,
          video: true,
          reasoning: true,
        },
      ),
    ).toEqual(['text', 'tools', 'reasoning', 'image', 'audio', 'video', 'files', 'signatures']);
  });

  it('projects only the suffix while sending the complete authorized input to the model', async () => {
    const { input, owner } = fixture();
    input.turnId = 'prefix-evidence';
    input.systemRole = 'system';
    input.messages[0].content = 'past'.repeat(64 * 1024);
    owner.plan.tracePolicy = 'full';
    rememberPrefix(input, owner);
    for (let index = 0; index < 4; index++) {
      const delta = create(StreamModelRequestSchema, {
        turnId: input.turnId,
        epoch: input.epoch,
        provider: input.provider,
        model: input.model,
        systemRole: input.systemRole,
        plan: input.plan,
        acceptEvidenceDelta: true,
        retainPrefix: 1 + index,
        baseDigest: input.planDigest,
        planDigest: `next-` + index,
        messages: [{ role: 'assistant', content: 'more' }],
      });
      const full = expandPrefix(delta)!;
      const prefix = evidencePrefix(full, owner);
      expect(prefix).toMatchObject({ count: index + 2, digest: input.planDigest });
      if (index > 0) expect(prefix?.projectionDigest).toHaveLength(64);
      const stale = expandPrefix(
        create(StreamModelRequestSchema, {
          ...delta,
          evidenceBase: create(ProjectionCursorSchema, {
            count: index + 2,
            requestDigest: 'different',
            projectionDigest: 'stale',
          }),
        }),
      )!;
      expect(evidencePrefix(stale, owner)).toBeUndefined();
      const payload = await payloadFor(owner, full);
      expect(payload.messages).toHaveLength(index + 3);
      expect(payload.messages[1].content).toHaveLength(256 * 1024);
      const evidence = evidenceFor({
        called: true,
        output: true,
        trace: true,
        digest: delta.planDigest,
        diagnostics: {
          providerRequest: {
            apiMode: 'sdk',
            sentAt: 1234,
            payload: {
              toJSON() {
                throw new Error('re-encoded SDK payload');
              },
            },
          },
        },
        payload,
        prefix,
      });
      expect(evidence).toMatchObject({
        messageBaseDigest: input.planDigest,
        retainedMessages: index + 2,
      });
      expect(JSON.parse(evidence.requestJson)).toMatchObject({
        model: 'a',
        messages: [{ role: 'assistant', content: 'more' }],
      });
      expect(evidence.requestJson.length).toBeLessThan(1024);
      expect(JSON.parse(evidence.mappingJson)).toMatchObject({
        retainedRoles: index + 2,
        roles: ['assistant'],
        encodedBytesKnown: false,
      });
      for (const mismatch of [
        { acceptEvidenceDelta: false },
        { systemRole: 'other' },
        { provider: 'other' },
        { model: 'other' },
      ]) {
        expect(evidencePrefix(expandPrefix({ ...delta, ...mismatch })!, owner)).toBeUndefined();
      }
      owner.plan.tracePolicy = 'off';
      expect(evidencePrefix(full, owner)).toBeUndefined();
      owner.plan.tracePolicy = 'full';
      rememberPrefix(full, owner, evidence.projectionCursor);
      input.planDigest = delta.planDigest;
    }
  });

  it('never inherits a partial prefix', () => {
    const { input, owner } = fixture();
    owner.plan.tracePolicy = 'full';
    input.turnId = 'dynamic-input';
    input.messages.push(
      create(StreamModelRequestSchema, {
        messages: [{ content: 'second', role: 'user' }],
      }).messages[0],
    );
    rememberPrefix(input, owner);
    for (const [retainPrefix, count] of [
      [1, undefined],
      [2, 2 + Number(!!input.systemRole)],
    ] as const) {
      const next = expandPrefix({
        ...input,
        acceptEvidenceDelta: true,
        retainPrefix,
        baseDigest: 'old',
        planDigest: 'new',
        messages: [],
      })!;
      expect(evidencePrefix(next, owner)?.count).toBe(count);
    }
  });

  it('rejects stale or oversized prefixes and isolates turn and epoch caches', () => {
    vi.useFakeTimers();
    try {
      const { input } = fixture();
      rememberPrefix(input);
      const delta = create(StreamModelRequestSchema, {
        turnId: input.turnId,
        epoch: input.epoch,
        retainPrefix: 1,
        baseDigest: 'old',
        planDigest: 'next',
        messages: [{ role: 'assistant', content: 'second' }],
      });
      expect(expandPrefix(delta)?.messages.map((item) => item.content)).toEqual([
        'first',
        'second',
      ]);
      for (const mismatch of [
        { baseDigest: 'else' },
        { retainPrefix: 2 },
        { epoch: 2n },
        { turnId: 'other' },
      ])
        expect(expandPrefix({ ...delta, ...mismatch })).toBeUndefined();
      vi.advanceTimersByTime(121_000);
      expect(expandPrefix(delta)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('provider boundary evidence', () => {
  const start: AttemptBoundary = {
    called: false,
    diagnostics: {},
    digest: 'digest',
    output: false,
    trace: true,
  };
  it('verifies the rendered prefix after a handoff and falls back on changed input', () => {
    const payload: NonNullable<AttemptBoundary['payload']> = {
      model: 'a',
      messages: [
        { role: 'system', content: 'instruction' },
        { role: 'user', content: 'question' },
      ],
    };
    const first = evidenceFor({ ...start, payload, route: 'r' });
    const base = first.projectionCursor!;
    expect(base).toMatchObject({ count: 2, requestDigest: 'digest' });
    const appended = {
      ...payload,
      messages: [...payload.messages, { role: 'assistant' as const, content: 'answer' }],
    };
    const handoff = { ...start, base, digest: 'next', payload: appended, route: 'r' };
    const second = evidenceFor(handoff);
    expect(second).toMatchObject({ messageBaseDigest: first.digest, retainedMessages: 2 });
    expect(JSON.parse(second.requestJson).messages).toEqual(appended.messages.slice(2));
    expect(JSON.parse(second.mappingJson)).toMatchObject({
      roles: ['assistant'],
      retainedRoles: 2,
    });
    expect(second.projectionCursor).toEqual(
      evidenceFor({ ...handoff, base: undefined }).projectionCursor,
    );
    expect(second.projectionCursor).toEqual(
      evidenceFor({
        ...handoff,
        prefix: { count: 2, digest: first.digest, projectionDigest: base.projectionDigest },
      }).projectionCursor,
    );
    for (const entry of [
      { route: 'different' },
      { base: { ...base, count: 3 } },
      { base: { ...base, requestDigest: '' } },
      { base: { ...base, projectionDigest: 'bad' } },
      { payload: { ...appended, model: 'different' } },
      { payload: { ...appended, messages: appended.messages.toReversed() } },
    ]) {
      const full = evidenceFor({ ...handoff, ...entry });
      expect(full).toMatchObject({ messageBaseDigest: '', retainedMessages: 0 });
      expect(JSON.parse(full.requestJson).messages).toHaveLength(3);
    }
    const minimal = evidenceFor({ ...handoff, trace: false });
    expect(minimal.requestJson).toBe('');
    expect(minimal.projectionCursor).toBeUndefined();
    expect(minimal.messageBaseDigest).toBe('');
  });

  it('does not revive removed attachments or retain signed URLs in projection cursors', () => {
    const secret = 'ephemeral-example';
    const attached = (url: string): NonNullable<AttemptBoundary['payload']> => ({
      model: 'a',
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url } }] }],
    });
    const first = evidenceFor({ ...start, payload: attached(secret) });
    const base = first.projectionCursor;
    const renewed = evidenceFor({ ...start, base, payload: attached('new-url') });
    expect(renewed.retainedMessages).toBe(1);
    for (const row of [first, renewed]) {
      expect(
        row.requestJson + row.mappingJson + JSON.stringify(row.projectionCursor),
      ).not.toContain(secret);
    }
    const removed = evidenceFor({
      ...start,
      base,
      payload: { model: 'a', messages: [{ role: 'user', content: [] }] },
    });
    expect(removed.retainedMessages).toBe(0);
    expect(JSON.parse(removed.requestJson).messages).toEqual([{ role: 'user', content: [] }]);
  });
  it('permits repairs only before send or on an explicit rejection', () => {
    expect(classifyFailure(start, new UnsupportedFeature())).toEqual({
      disposition: 'not_sent',
      errorClass: 'unsupported_feature',
    });
    const sent = { ...start, called: true };
    expect(classifyFailure(sent, { status: 400, code: 'context_length_exceeded' })).toEqual({
      disposition: 'rejected',
      errorClass: 'context_length_exceeded',
    });
    expect(classifyFailure(sent, { status: 429 })).toEqual({
      disposition: 'rejected',
      errorClass: 'rate_limited',
    });
    expect(classifyFailure({ ...sent, output: true }, { status: 429 }).disposition).toBe('unknown');
    expect(
      classifyFailure(sent, { status: '400', code: 'context_length_exceeded' }).disposition,
    ).toBe('unknown');
    expect(classifyFailure(sent, new Error('HTTP 400 context_length_exceeded')).disposition).toBe(
      'unknown',
    );
    expect(classifyFailure(sent, { status: 413 }).errorClass).toBe('request_too_large');
    expect(classifyFailure(sent, new Error('network error')).disposition).toBe('unknown');
  });
  it.each([
    ['an outage', { errorType: 'ProviderBizError', error: { status: 503 } }, true],
    ['a dropped connection', new Error('fetch failed: ECONNRESET'), true],
    ['an unnamed failure', { errorType: 'ProviderBizError', error: { status: 404 } }, true],
    ['a refused request', { errorType: 'ProviderBizError', error: { status: 400 } }, false],
    ['a bad key', { errorType: 'InvalidProviderAPIKey', error: { status: 401 } }, false],
    ['a spent quota', { errorType: 'InsufficientQuota', error: { status: 429 } }, false],
  ])('repeats %s only when the legacy runtime does', (_name, error, retry) => {
    const failure = classifyFailure({ ...start, called: true }, error);
    expect(failure.errorClass).toBe('provider_error');
    const { mappingJson } = evidenceFor({ ...start, called: true }, failure);
    expect(JSON.parse(mappingJson).retry).toBe(retry);
  });
  it('does not substitute runtime entry for a send timestamp', () => {
    const missing = evidenceFor(
      { ...start, startedAt: 700, called: true },
      { disposition: 'unknown', errorClass: 'provider_error' },
    );
    expect(missing.dispatchedAtMs).toBe(0n);
    expect(JSON.parse(missing.mappingJson)).toMatchObject({
      runtimeCalledAtMs: 700,
      native: false,
    });
  });
  it('keeps provider diagnostics private even in a full trace', () => {
    const secret = 'example-secret-never-emit';
    const evidence = evidenceFor({
      ...start,
      called: true,
      diagnostics: {
        providerRequest: {
          apiMode: 'native',
          sentAt: 1001,
          payload: { authorization: secret },
          endpoint: secret,
        },
      },
      payload: {
        model: 'a',
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: secret } }] }],
      },
    });
    expect(evidence).toMatchObject({ protocol: 'native', dispatchedAtMs: 1001n, digest: 'digest' });
    expect(evidence.requestJson).toContain('attachment');
    expect(evidence.requestJson + evidence.mappingJson).not.toContain(secret);
  });
});
