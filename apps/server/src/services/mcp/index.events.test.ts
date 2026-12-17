// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startEventsServer } from '@/libs/mcp/__tests__/fixtures/eventsServer';
import { getMcpEventErrorName } from '@/libs/mcp/events/errors';

import { MCPService } from './index';

vi.mock('./deps', () => ({ mcpSystemDepsCheckService: {} }));

const owner = { userId: 'user-1' };

describe('MCPService events session integration', () => {
  let fixture: Awaited<ReturnType<typeof startEventsServer>>;
  let service: MCPService;
  beforeEach(async () => {
    // The fixture listens on loopback, which the client's SSRF guard refuses by default.
    vi.stubEnv('SSRF_ALLOW_IP_ADDRESS_LIST', '127.0.0.1');
    fixture = await startEventsServer();
    service = new MCPService();
  });
  afterEach(async () => {
    await Promise.all([...service['clients'].values()].map((client) => client.disconnect()));
    await fixture.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  const params = () => ({ name: 'fixture', type: 'http' as const, url: fixture.url });

  it('caches separately for events-enabled and plain sessions', async () => {
    expect(await service.getEventsCapability(params(), { mcpEvents: false, owner })).toMatchObject({
      supported: false,
    });
    expect(await service.getEventsCapability(params(), { owner })).toMatchObject({
      supported: true,
    });
    expect((await service.listEvents(params(), { owner })).length).toBe(2);
    expect(fixture.requests.filter((request) => request.method === 'server/discover')).toHaveLength(
      2,
    );
  });

  it('preserves an upstream SEP error through the TRPC service boundary', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const error: unknown = await service
      .subscribeEvent(
        params(),
        {
          name: 'CallbackEndpointError',
          delivery: {
            mode: 'webhook',
            url: 'https://receiver.example/callback',
            secret: 'whsec_fixture',
          },
        },
        { owner },
      )
      .catch((error: unknown) => error);
    expect(getMcpEventErrorName(error)).toBe('CallbackEndpointError');
  });
});
