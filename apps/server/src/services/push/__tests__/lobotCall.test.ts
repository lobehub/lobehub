import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type LobotCall, ringLobotPhones } from '../lobotCall';

const { mockDeleteTokens, mockGetApnsConfig, mockListByUserId, mockSendApnsAlert } = vi.hoisted(
  () => ({
    mockDeleteTokens: vi.fn(),
    mockGetApnsConfig: vi.fn(),
    mockListByUserId: vi.fn(),
    mockSendApnsAlert: vi.fn(),
  }),
);

vi.mock('../apns', () => ({
  getApnsConfig: mockGetApnsConfig,
  sendApnsAlert: mockSendApnsAlert,
}));

vi.mock('@/database/models/pushToken', () => ({
  deletePushTokensByExpoTokens: mockDeleteTokens,
  PushTokenModel: vi.fn(function () {
    return { listByUserId: mockListByUserId };
  }),
}));

vi.mock('@/database/server', () => ({ serverDB: {} }));

const call: LobotCall = {
  agentAvatar: '🤖',
  agentId: 'agt_1',
  agentName: 'Justin',
  channelId: 'chn_1',
  id: 'b7f7a2f4-6c5e-4f0c-9a53-0a8c4f1f2f10',
  opening: 'The release is stuck on the database migration. Roll it back?',
};

describe('ringLobotPhones', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: new Date('2026-12-30T08:00:00.000Z') });
    mockGetApnsConfig.mockReturnValue({ keyId: 'k' });
  });
  afterEach(() => vi.useRealTimers());

  it('rings each phone over the VoIP topic, once, and forgets dead tokens', async () => {
    mockListByUserId.mockResolvedValueOnce([
      { apnsEnvironment: 'sandbox', deviceId: 'a:voip', expoToken: 'aa' },
      { apnsEnvironment: 'production', deviceId: 'b:voip', expoToken: 'bb' },
    ]);
    mockSendApnsAlert
      .mockResolvedValueOnce({ deadToken: false, ok: true })
      .mockResolvedValueOnce({ deadToken: true, ok: false, reason: 'Unregistered' });

    await expect(ringLobotPhones('user-1', { ...call, workspaceId: 'ws_1' })).resolves.toEqual({
      phones: 1,
    });

    // Only the PushKit tokens: a VoIP push to an ordinary one, or the reverse, is refused by APNs.
    expect(mockListByUserId).toHaveBeenCalledWith('lobot-voip');
    expect(mockSendApnsAlert).toHaveBeenCalledWith(
      { keyId: 'k' },
      {
        environment: 'sandbox',
        expiration: 0,
        payload: {
          aps: {},
          call: {
            ...call,
            expiresAt: '2026-12-30T08:00:45.000Z',
            userId: 'user-1',
            workspaceId: 'ws_1',
          },
          type: 'agent_call',
        },
        pushType: 'voip',
        token: 'aa',
        topic: 'com.lobehub.lobot.voip',
      },
    );
    expect(mockDeleteTokens).toHaveBeenCalledWith({}, ['bb']);
  });

  it('keeps the payload within what APNs takes', async () => {
    mockListByUserId.mockResolvedValueOnce([{ deviceId: 'a:voip', expoToken: 'aa' }]);
    mockSendApnsAlert.mockResolvedValueOnce({ deadToken: false, ok: true });

    await ringLobotPhones('user-1', {
      ...call,
      agentAvatar: `data:image/png;base64,${'A'.repeat(20_000)}`,
      agentName: '名'.repeat(1000),
      opening: '开'.repeat(200),
    });

    const { payload } = mockSendApnsAlert.mock.calls[0][1];
    expect(payload.call.agentAvatar).toBeNull();
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(4096);
  });

  it('says why no phone rang', async () => {
    mockListByUserId.mockResolvedValueOnce([]);
    await expect(ringLobotPhones('user-1', call)).resolves.toEqual({
      failedReason: 'no_tokens',
      phones: 0,
    });

    mockListByUserId.mockResolvedValue([{ deviceId: 'a:voip', expoToken: 'aa' }]);
    mockGetApnsConfig.mockReturnValueOnce(undefined);
    await expect(ringLobotPhones('user-1', call)).resolves.toEqual({
      failedReason: 'apns_not_configured',
      phones: 0,
    });
    expect(mockSendApnsAlert).not.toHaveBeenCalled();

    mockSendApnsAlert.mockResolvedValueOnce({ deadToken: false, ok: false, reason: 'timeout' });
    await expect(ringLobotPhones('user-1', call)).resolves.toEqual({
      failedReason: 'all_send_failed',
      phones: 0,
    });
  });
});
