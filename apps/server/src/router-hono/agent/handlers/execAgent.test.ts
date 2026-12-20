import { TRPCError } from '@trpc/server';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { execAgent } from './execAgent';

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => ({}) }));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    execAgent = run;
  },
}));

describe('internal legacy execAgent HTTP boundary', () => {
  const app = new Hono().post('/', execAgent);
  const request = () =>
    app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'u', agentId: 'a', prompt: 'test' }),
    });
  it('propagates a negotiation refusal without converting it to a retryable 500', async () => {
    run.mockRejectedValueOnce(
      new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Use the Go agent gateway.' }),
    );
    const response = await request();
    expect(response.status).toBe(412);
    expect(await response.json()).toMatchObject({ error: 'Use the Go agent gateway.' });
  });
  it('preserves an accepted legacy operation', async () => {
    run.mockResolvedValueOnce({ operationId: 'op_legacy', success: true });
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ operationId: 'op_legacy', success: true });
  });
});
