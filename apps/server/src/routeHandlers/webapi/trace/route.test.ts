// @vitest-environment node
import { TraceEventType } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { POST } from './route';

const { afterCallbacks, mockAuth, mockRecord, traceClientState } = vi.hoisted(() => ({
  afterCallbacks: [] as (() => Promise<void>)[],
  mockAuth: { userId: 'user-a' as string | undefined },
  mockRecord: vi.fn(),
  traceClientState: { enabled: true, shutdownAsync: vi.fn() },
}));

vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  after: (cb: () => Promise<void>) => afterCallbacks.push(cb),
}));

vi.mock('@/server/routeHandlers/middleware/auth', () => ({
  checkAuth: (handler: any) => async (req: Request, options: any) => {
    if (!mockAuth.userId) return new Response(undefined, { status: 401 });
    return handler(req, { ...options, userId: mockAuth.userId });
  },
}));

vi.mock('@/libs/traces', () => ({
  TraceClient: vi.fn().mockImplementation(function () {
    return traceClientState;
  }),
}));

vi.mock('@/libs/traces/userEvent', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordUserTraceEvent: mockRecord,
}));

const request = (body: unknown) =>
  new Request('http://localhost/webapi/trace', {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    method: 'POST',
  });

const options = { params: Promise.resolve({}) } as any;

const validBody = {
  content: 'a',
  eventType: TraceEventType.ModifyMessage,
  nextContent: 'b',
  traceId: 'trace',
};

describe('POST /webapi/trace', () => {
  beforeEach(() => {
    afterCallbacks.length = 0;
    mockAuth.userId = 'user-a';
    traceClientState.enabled = true;
    mockRecord.mockReset();
    traceClientState.shutdownAsync.mockReset();
  });

  it('rejects unauthenticated requests', async () => {
    mockAuth.userId = undefined;

    const res = await POST(request(validBody), options);

    expect(res.status).toBe(401);
    expect(afterCallbacks).toHaveLength(0);
  });

  it('rejects malformed bodies', async () => {
    expect((await POST(request('not json'), options)).status).toBe(400);
    expect((await POST(request({ ...validBody, nextContent: 1 }), options)).status).toBe(400);
    expect(afterCallbacks).toHaveLength(0);
  });

  it('does nothing when tracing is disabled', async () => {
    traceClientState.enabled = false;

    const res = await POST(request(validBody), options);

    expect(res.status).toBe(201);
    expect(afterCallbacks).toHaveLength(0);
  });

  it('records the event for the signed-in user', async () => {
    const res = await POST(request(validBody), options);

    expect(res.status).toBe(201);
    expect(afterCallbacks).toHaveLength(1);

    await afterCallbacks[0]();

    expect(mockRecord).toHaveBeenCalledWith(
      traceClientState,
      expect.objectContaining({ traceId: 'trace' }),
    );
    expect(traceClientState.shutdownAsync).toHaveBeenCalled();
  });
});
