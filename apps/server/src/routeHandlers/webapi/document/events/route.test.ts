// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertContentsNotInRestrictedKnowledgeBase: vi.fn(),
  canReadDocument: vi.fn(),
  getDocumentById: vi.fn(),
  signal: undefined as AbortSignal | undefined,
  subscribeResourceEvents: vi.fn(),
  writeConnection: vi.fn(),
  writeHeartbeat: vi.fn(),
  writeStreamEvent: vi.fn(),
}));

vi.mock('@lobechat/utils/server', () => ({
  createSSEHeaders: () => ({ 'Content-Type': 'text/event-stream' }),
  createSSEWriter: () => ({
    writeConnection: mocks.writeConnection,
    writeHeartbeat: mocks.writeHeartbeat,
    writeStreamEvent: mocks.writeStreamEvent,
  }),
}));

vi.mock('@/server/routeHandlers/middleware/auth', () => ({
  checkAuth:
    (handler: (req: Request, context: { serverDB: object; userId: string }) => Promise<Response>) =>
    (req: Request) =>
      handler(req, { serverDB: {}, userId: 'user-1' }),
}));

vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    canReadDocument = mocks.canReadDocument;
    getDocumentById = mocks.getDocumentById;
  },
}));

vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  assertContentsNotInRestrictedKnowledgeBase: mocks.assertContentsNotInRestrictedKnowledgeBase,
}));

vi.mock('@/server/services/resourceEvents', () => ({
  subscribeResourceEvents: mocks.subscribeResourceEvents,
}));

vi.mock('../../_utils/workspace', () => ({
  resolveValidWorkspaceIdFromRequest: vi.fn().mockResolvedValue('workspace-1'),
}));

const { GET } = await import('./route');

describe('document event stream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.signal = undefined;
    mocks.canReadDocument.mockResolvedValue(true);
    mocks.getDocumentById.mockResolvedValue({ id: 'docs_1' });
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockResolvedValue(undefined);
    mocks.subscribeResourceEvents.mockImplementation(
      (_ref: unknown, _onEvent: unknown, signal: AbortSignal) => {
        mocks.signal = signal;
        return new Promise(() => {});
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects subscription when the document is in a restricted knowledge base', async () => {
    mocks.assertContentsNotInRestrictedKnowledgeBase.mockRejectedValueOnce(
      new TRPCError({
        code: 'FORBIDDEN',
        message: 'Only knowledge base managers can view this document',
      }),
    );

    const response = await GET(
      new Request('https://example.com/webapi/document/events?documentId=docs_1'),
      { params: Promise.resolve({}) },
    );

    expect(response.status).toBe(404);
    expect(mocks.subscribeResourceEvents).not.toHaveBeenCalled();
    expect(mocks.getDocumentById).not.toHaveBeenCalled();
  });

  it('closes the stream on heartbeat once knowledge-base restrictions block the document', async () => {
    mocks.assertContentsNotInRestrictedKnowledgeBase
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only knowledge base managers can view this document',
        }),
      );

    const response = await GET(
      new Request('https://example.com/webapi/document/events?documentId=docs_1'),
      { params: Promise.resolve({}) },
    );
    expect(response.status).toBe(200);
    expect(mocks.signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(mocks.assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledTimes(2);
    expect(mocks.signal?.aborted).toBe(true);
    expect(mocks.writeHeartbeat).not.toHaveBeenCalled();
  });

  it('keeps sending heartbeats while the caller still has access', async () => {
    const response = await GET(
      new Request('https://example.com/webapi/document/events?documentId=docs_1'),
      { params: Promise.resolve({}) },
    );
    expect(response.status).toBe(200);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(mocks.signal?.aborted).toBe(false);
    expect(mocks.writeHeartbeat).toHaveBeenCalledTimes(1);
    await response.body?.cancel();
    expect(mocks.signal?.aborted).toBe(true);
  });
});
