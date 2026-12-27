// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import app from './index';

const readComposioFlow = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/redis', () => ({
  redisService: { connectorOAuth: { readComposioFlow } },
}));

beforeEach(() => {
  readComposioFlow.mockReset().mockResolvedValue(null);
});

describe('GET /api/composio/oauth/start', () => {
  it("sends the window on to the flow's own sign-in page", async () => {
    readComposioFlow.mockResolvedValue({ redirectUrl: 'https://connect.composio.dev/link/1' });
    const res = await app.request(
      '/api/composio/oauth/start?state=flow-1&url=https://evil.example',
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://connect.composio.dev/link/1');
    expect(readComposioFlow).toHaveBeenCalledWith('flow-1');
  });

  it.each(['?state=gone', ''])('explains an expired or missing flow (%s)', async (query) => {
    const res = await app.request(`/api/composio/oauth/start${query}`);
    expect(res.status).toBe(410);
    expect(res.headers.get('location')).toBeNull();
  });
});
