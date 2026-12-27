import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { describe, expect, it } from 'vitest';

import { createHttpRequestMetrics } from './httpRequests';
import { createTrpcProcedureReader } from './routeLabel';

const response = () => {
  const emitter = new EventEmitter() as EventEmitter & Partial<ServerResponse>;
  Object.assign(emitter, {
    getHeader: () => undefined,
    headersSent: false,
    statusCode: 200,
    writeHead: () => emitter,
  });
  return emitter as unknown as ServerResponse;
};

describe('createHttpRequestMetrics oldest()', () => {
  it('names tRPC procedures and only counts long polls', () => {
    let now = 0;
    const http = createHttpRequestMetrics({
      classify: (_method, url) => (url?.startsWith('/trpc/') ? '/trpc/lambda/aiAgent.*' : 'other'),
      now: () => now,
      observe: () => {},
      procedures: createTrpcProcedureReader({ trpcRouters: { lambda: ['aiAgent'] } }),
    });

    http.onRequest(
      { method: 'POST', url: '/trpc/lambda/aiAgent.waitHeteroSteer' } as IncomingMessage,
      response(),
    );
    now = 10;
    http.onRequest(
      { method: 'POST', url: '/trpc/lambda/aiAgent.execAgent?batch=1' } as IncomingMessage,
      response(),
    );
    now = 20;
    http.onRequest({ method: 'POST', url: '/api/agent/run' } as IncomingMessage, response());
    now = 100;

    expect(http.inFlight).toBe(3);
    expect(http.oldest()).toEqual([
      'POST /trpc/lambda/aiAgent.* [aiAgent.execAgent] 90ms',
      'POST other 80ms',
      '+1 long polls',
    ]);
  });
});
