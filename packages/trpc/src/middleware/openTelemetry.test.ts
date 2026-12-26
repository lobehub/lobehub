import type * as OtelTrpcModule from '@lobechat/observability-otel/trpc';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as TraceparentModule from '@/libs/observability/traceparent';
import { injectSpanTraceHeaders } from '@/libs/observability/traceparent';

import { openTelemetry } from './openTelemetry';

const spanContext = {
  traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  spanId: 'bbbbbbbbbbbbbbbb',
  traceFlags: 1,
};

const mocks = vi.hoisted(() => ({
  capturedMiddleware: undefined as any,
  recordRequestSize: vi.fn(),
}));

vi.mock('@lobechat/observability-otel/trpc', async (importOriginal) => {
  const actual = await importOriginal<typeof OtelTrpcModule>();

  return {
    ...actual,
    serverRequestSizeHistogram: { record: mocks.recordRequestSize },
  };
});

vi.mock('@lobechat/observability-otel/api', () => {
  const tracer = {
    startSpan: vi.fn(() => ({
      spanContext: () => spanContext,
      setStatus: vi.fn(),
      setAttribute: vi.fn(),
      end: vi.fn(),
    })),
  };

  return {
    SpanKind: { SERVER: 'server' },
    SpanStatusCode: { OK: 1, ERROR: 2 },
    context: {
      active: vi.fn(() => ({})),
      with: vi.fn((_ctx, fn) => fn()),
    },
    diag: { debug: vi.fn(), error: vi.fn() },
    trace: {
      getTracer: vi.fn(() => tracer),
      setSpan: vi.fn((_ctx, span) => span),
    },
    propagation: { inject: vi.fn() },
  };
});

vi.mock('../lambda/init', () => {
  const middleware = (fn: any) => {
    mocks.capturedMiddleware = fn;
    return fn;
  };

  return {
    trpc: {
      middleware,
    },
  };
});

vi.mock('@/libs/observability/traceparent', async () => {
  const actual = await vi.importActual<typeof TraceparentModule>(
    '@/libs/observability/traceparent',
  );
  return {
    ...actual,
    injectSpanTraceHeaders: vi.fn(actual.injectSpanTraceHeaders),
  };
});

describe('openTelemetry middleware', () => {
  const invokeOpenTelemetry = openTelemetry as unknown as (opts: {
    ctx: Record<string, unknown>;
    getRawInput: () => Promise<unknown>;
    next: () => Promise<unknown>;
    path: string;
    type: string;
  }) => Promise<unknown>;

  beforeEach(() => {
    vi.resetAllMocks();
    process.env.ENABLE_TELEMETRY = 'true';
  });

  it('injects trace headers into response headers', async () => {
    const ctx = { resHeaders: new Headers() };
    const middleware = mocks.capturedMiddleware || openTelemetry;

    expect(typeof middleware).toBe('function');

    const result = await middleware({
      ctx: ctx as any,
      getRawInput: () => undefined,
      next: vi.fn().mockResolvedValue({ ok: true, data: null }),
      path: 'foo.bar',
      type: 'query',
    });

    expect(result).toEqual({ ok: true, data: null });
    expect(ctx.resHeaders?.get('traceparent')).toBe(
      '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01',
    );
    expect(injectSpanTraceHeaders).toHaveBeenCalled();
  });

  it('records the byte length of the serialized raw input as the request size', async () => {
    const input = { text: '你好', id: 1 };

    await invokeOpenTelemetry({
      ctx: {},
      getRawInput: async () => input,
      next: vi.fn().mockResolvedValue({ ok: true, data: null }),
      path: 'foo.bar',
      type: 'mutation',
    });

    expect(mocks.recordRequestSize).toHaveBeenCalledTimes(1);
    expect(mocks.recordRequestSize).toHaveBeenCalledWith(
      new TextEncoder().encode(JSON.stringify(input)).length,
      expect.any(Object),
    );
  });

  it('does not reject or leak an unhandled rejection when reading the raw input fails', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    try {
      const aborted = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
      const nextResult = { ok: true, data: null };

      const result = await invokeOpenTelemetry({
        ctx: {},
        getRawInput: () => Promise.reject(aborted),
        next: vi.fn().mockResolvedValue(nextResult),
        path: 'aiChat.outputJSON',
        type: 'mutation',
      });

      // give Node a chance to emit `unhandledRejection`
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(result).toBe(nextResult);
      expect(unhandled).not.toHaveBeenCalled();
      expect(mocks.recordRequestSize).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
