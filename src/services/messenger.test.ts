import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lambdaClient } from '@/libs/trpc/client';

import { messengerService } from './messenger';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    messenger: {
      availablePlatforms: { query: vi.fn() },
      confirmLink: { mutate: vi.fn() },
      createWechatQrSession: { mutate: vi.fn() },
      getMyLink: { query: vi.fn() },
      listAgentsForBinding: { query: vi.fn() },
      listBindingScopes: { query: vi.fn() },
      listMyInstallations: { query: vi.fn() },
      listMyLinks: { query: vi.fn() },
      peekLinkToken: { query: vi.fn() },
      pollWechatQrSession: { mutate: vi.fn() },
      setActiveAgent: { mutate: vi.fn() },
      uninstallInstallation: { mutate: vi.fn() },
      unlink: { mutate: vi.fn() },
    },
  },
}));

const messenger = (lambdaClient as any).messenger;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('messengerService', () => {
  it('listAgentsForBinding defaults to the personal scope (workspaceId=null)', async () => {
    messenger.listAgentsForBinding.query.mockResolvedValueOnce([]);
    await messengerService.listAgentsForBinding();
    expect(messenger.listAgentsForBinding.query).toHaveBeenCalledWith({ workspaceId: null });
  });

  it('listAgentsForBinding forwards the workspace scope', async () => {
    messenger.listAgentsForBinding.query.mockResolvedValueOnce([]);
    await messengerService.listAgentsForBinding('ws_1');
    expect(messenger.listAgentsForBinding.query).toHaveBeenCalledWith({ workspaceId: 'ws_1' });
  });

  it('createWechatQrSession starts the connection before an Agent is selected', async () => {
    messenger.createWechatQrSession.mutate.mockResolvedValueOnce({ sessionId: 'session-1' });

    await messengerService.createWechatQrSession();

    expect(messenger.createWechatQrSession.mutate).toHaveBeenCalledWith();
  });

  it('getMyLink forwards platform + tenantId', async () => {
    await messengerService.getMyLink('slack', 'T_ACME');
    expect(messenger.getMyLink.query).toHaveBeenCalledWith({
      platform: 'slack',
      tenantId: 'T_ACME',
    });
  });

  it('getMyLink works without a tenantId (global-bot platforms)', async () => {
    await messengerService.getMyLink('telegram');
    expect(messenger.getMyLink.query).toHaveBeenCalledWith({
      platform: 'telegram',
      tenantId: undefined,
    });
  });
});
