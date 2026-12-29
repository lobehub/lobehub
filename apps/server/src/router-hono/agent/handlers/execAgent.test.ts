import { TRPCError } from '@trpc/server';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { requireGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { GoAgentRuntimeRefusedError } from '@/server/services/goAgentRuntime/admissionError';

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
    run.mockRejectedValueOnce(new GoAgentRuntimeRefusedError('Use the Go agent gateway.'));
    const response = await request();
    expect(response.status).toBe(412);
    expect(await response.json()).toMatchObject({
      error:
        'Use the Go agent gateway. You can also switch this conversation to the previous engine.',
    });
  });
  it('refuses a Go conversation on a server without the Go gateway', async () => {
    run.mockImplementationOnce(async () => requireGoAgentRuntimeDeployment(undefined));
    const response = await request();
    expect(response.status).toBe(412);
  });
  it('reports any other refusal as a failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    run.mockRejectedValueOnce(
      new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The device is not available.' }),
    );
    const response = await request();
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: 'The device is not available.' });
  });
  it('preserves an accepted legacy operation', async () => {
    run.mockResolvedValueOnce({ operationId: 'op_legacy', success: true });
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ operationId: 'op_legacy', success: true });
  });
});
