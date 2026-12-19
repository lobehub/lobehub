import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';

import { refreshOperationTicket, requireOperationGateway } from './gatewayStartRequest';

vi.mock('@/services/aiAgent', () => ({ aiAgentService: { refreshGatewayToken: vi.fn() } }));
vi.mock('@/services/shareChat', () => ({ shareChatService: { refreshGatewayToken: vi.fn() } }));
vi.mock('@/helpers/gatewayMode', () => ({
  getGatewayServerConfig: () => ({}),
  operationGatewayUrl: () => undefined,
}));

describe('Go visitor routing', () => {
  afterEach(() => vi.clearAllMocks());
  const ticket = {
    engine: 'go-v1' as const,
    gatewayUrl: 'https://go.test',
    operationId: 'op1',
    scope: 'visitor',
    token: 'visitor-ticket',
  };
  const refresh = () => refreshOperationTicket('t', 'shared', 'go-v1', 'op1');

  it('does not require a separately exposed owner gateway and never reads an owner token', async () => {
    expect(requireOperationGateway('go-v1', 'shared', ticket)).toBe(ticket.gatewayUrl);
    vi.mocked(shareChatService.refreshGatewayToken).mockResolvedValueOnce(ticket);
    await expect(refresh()).resolves.toEqual({
      observer: true,
      token: ticket.token,
      visitorGateway: ticket.gatewayUrl,
    });
    expect(shareChatService.refreshGatewayToken).toHaveBeenCalledWith('shared', 't');
    expect(aiAgentService.refreshGatewayToken).not.toHaveBeenCalled();
  });

  it.each([
    { scope: 'owner' },
    { gatewayUrl: undefined },
    { operationId: 'op2' },
    { engine: 'legacy' as const },
  ])('fails closed for an unexpected route %o', async (override) => {
    vi.mocked(shareChatService.refreshGatewayToken).mockResolvedValueOnce({
      ...ticket,
      ...override,
    });
    await expect(refresh()).rejects.toThrow();
    expect(aiAgentService.refreshGatewayToken).not.toHaveBeenCalled();
  });
});
