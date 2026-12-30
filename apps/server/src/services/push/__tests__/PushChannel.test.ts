import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PushChannel } from '../PushChannel';
import type { PushDeliveryContext, PushTicketRecord } from '../types';

const mockListByUserId = vi.fn();
const { mockLog } = vi.hoisted(() => ({ mockLog: vi.fn() }));

vi.mock('debug', () => ({ default: () => mockLog }));

const { mockDeleteTokens, mockGetApnsConfig, mockSendApnsAlert } = vi.hoisted(() => ({
  mockDeleteTokens: vi.fn(),
  mockGetApnsConfig: vi.fn(),
  mockSendApnsAlert: vi.fn(),
}));

vi.mock('../apns', () => ({
  getApnsConfig: mockGetApnsConfig,
  sendApnsAlert: mockSendApnsAlert,
}));

vi.mock('@/database/models/pushToken', () => ({
  deletePushTokensByExpoTokens: mockDeleteTokens,
  PushTokenModel: vi.fn(function () {
    return {
      listByUserId: mockListByUserId,
    };
  }),
}));

vi.mock('@/database/server', () => ({ serverDB: {} }));

const ctx: PushDeliveryContext = {
  actionUrl: '/image?topic=t1',
  content: 'Your image is ready.',
  notificationId: 'notif-1',
  title: 'Image Generated',
  userId: 'user-1',
};

const makeExpoMock = (overrides: Partial<any> = {}) => ({
  chunkPushNotifications: (msgs: any[]) => [msgs],
  chunkPushNotificationReceiptIds: (ids: string[]) => [ids],
  isExpoPushToken: (t: string) => t.startsWith('ExponentPushToken['),
  sendPushNotificationsAsync: vi.fn(),
  ...overrides,
});

describe('PushChannel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns no_tokens when the user has no push_tokens row', async () => {
    mockListByUserId.mockResolvedValueOnce([]);

    const expo = makeExpoMock();
    const channel = new PushChannel(expo as any);

    const result = await channel.deliver(ctx);

    expect(result).toEqual({ failedReason: 'no_tokens', status: 'failed' });
    expect(expo.sendPushNotificationsAsync).not.toHaveBeenCalled();
  });

  it('returns invalid_tokens when all stored tokens are malformed', async () => {
    mockListByUserId.mockResolvedValueOnce([
      { deviceId: 'a', expoToken: 'not-a-real-token' },
      { deviceId: 'b', expoToken: 'also-bad' },
    ]);

    const expo = makeExpoMock({
      isExpoPushToken: () => false,
    });
    const channel = new PushChannel(expo as any);

    const result = await channel.deliver(ctx);
    expect(result.status).toBe('failed');
    expect(result.failedReason).toBe('invalid_tokens');
  });

  it('sends one Expo message per token and embeds ticket→token mapping', async () => {
    mockListByUserId.mockResolvedValueOnce([
      { deviceId: 'iphone', expoToken: 'ExponentPushToken[A]' },
      { deviceId: 'pixel', expoToken: 'ExponentPushToken[B]' },
    ]);

    const expo = makeExpoMock();
    expo.sendPushNotificationsAsync.mockResolvedValueOnce([
      { id: 'ticket-1', status: 'ok' },
      { id: 'ticket-2', status: 'ok' },
    ]);

    const channel = new PushChannel(expo as any);
    const result = await channel.deliver(ctx);

    expect(result.status).toBe('sent');
    const records = JSON.parse(result.providerMessageId!) as PushTicketRecord[];
    expect(records).toEqual([
      { expoToken: 'ExponentPushToken[A]', ticketId: 'ticket-1' },
      { expoToken: 'ExponentPushToken[B]', ticketId: 'ticket-2' },
    ]);

    const sentMessages = expo.sendPushNotificationsAsync.mock.calls[0][0];
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[0]).toMatchObject({
      body: ctx.content,
      channelId: 'default',
      data: { notificationId: 'notif-1', url: '/image?topic=t1' },
      priority: 'high',
      sound: 'default',
      title: ctx.title,
      to: 'ExponentPushToken[A]',
    });
  });

  it('excludes only devices already delivered through another system surface', async () => {
    mockListByUserId.mockResolvedValueOnce([
      { deviceId: 'activitykit-success', expoToken: 'ExponentPushToken[A]' },
      { deviceId: 'activitykit-failed', expoToken: 'ExponentPushToken[B]' },
      { deviceId: 'android-fallback', expoToken: 'ExponentPushToken[C]' },
    ]);

    const expo = makeExpoMock();
    expo.sendPushNotificationsAsync.mockResolvedValueOnce([
      { id: 'ticket-2', status: 'ok' },
      { id: 'ticket-3', status: 'ok' },
    ]);

    const channel = new PushChannel(expo as any);
    const result = await channel.deliver({
      ...ctx,
      pushPresentation: { excludeDeviceIds: ['activitykit-success'] },
    });

    expect(result.status).toBe('sent');
    expect(
      expo.sendPushNotificationsAsync.mock.calls[0][0].map((message: any) => message.to),
    ).toEqual(['ExponentPushToken[B]', 'ExponentPushToken[C]']);
  });

  it('does not call Expo when every registered device was explicitly excluded', async () => {
    mockListByUserId.mockResolvedValueOnce([
      { deviceId: 'iphone', expoToken: 'ExponentPushToken[A]' },
    ]);

    const expo = makeExpoMock();
    const channel = new PushChannel(expo as any);
    const result = await channel.deliver({
      ...ctx,
      pushPresentation: { excludeDeviceIds: ['iphone'] },
    });

    expect(result).toEqual({ status: 'delivered' });
    expect(expo.sendPushNotificationsAsync).not.toHaveBeenCalled();
  });

  it('adds mutable content, image, and custom data for a rich agent notification', async () => {
    mockListByUserId.mockResolvedValueOnce([
      { deviceId: 'iphone', expoToken: 'ExponentPushToken[A]' },
    ]);

    const expo = makeExpoMock();
    expo.sendPushNotificationsAsync.mockResolvedValueOnce([{ id: 'ticket-1', status: 'ok' }]);

    const channel = new PushChannel(expo as any);
    await channel.deliver({
      ...ctx,
      pushPresentation: {
        data: {
          agentAvatar: '🤖',
          agentAvatarBackgroundColor: '#ff0000',
          agentId: 'agt_1',
          lobePushStyle: 'agent_message',
          notificationId: 'spoofed-notification',
          type: 'spoofed_type',
          url: '/malicious-target',
        },
        image: 'https://example.com/avatar.png',
        mutableContent: true,
      },
      type: 'agent_run_completed',
    });

    expect(expo.sendPushNotificationsAsync.mock.calls[0][0][0]).toMatchObject({
      data: {
        agentAvatar: '🤖',
        agentAvatarBackgroundColor: '#ff0000',
        agentId: 'agt_1',
        lobePushStyle: 'agent_message',
        notificationId: 'notif-1',
        type: 'agent_run_completed',
        url: '/image?topic=t1',
      },
      mutableContent: true,
      richContent: { image: 'https://example.com/avatar.png' },
    });
  });

  it('preserves an absolute review URL without logging its credential', async () => {
    const reviewToken = 'A'.repeat(43);
    const reviewUrl = `https://app.lobehub.com/agent-approval?reviewToken=${reviewToken}`;
    mockListByUserId.mockResolvedValueOnce([
      { deviceId: 'iphone', expoToken: 'ExponentPushToken[A]' },
    ]);

    const expo = makeExpoMock();
    expo.sendPushNotificationsAsync.mockResolvedValueOnce([{ id: 'ticket-1', status: 'ok' }]);

    const channel = new PushChannel(expo as any);
    await channel.deliver({ ...ctx, actionUrl: reviewUrl });

    expect(expo.sendPushNotificationsAsync.mock.calls[0][0][0].data.url).toBe(reviewUrl);
    expect(JSON.stringify(mockLog.mock.calls)).not.toContain(reviewToken);
  });

  it('drops send-time errors but still returns sent if at least one ticket succeeded', async () => {
    mockListByUserId.mockResolvedValueOnce([
      { deviceId: 'a', expoToken: 'ExponentPushToken[A]' },
      { deviceId: 'b', expoToken: 'ExponentPushToken[B]' },
    ]);

    const expo = makeExpoMock();
    expo.sendPushNotificationsAsync.mockResolvedValueOnce([
      { id: 'ticket-1', status: 'ok' },
      {
        details: { error: 'DeviceNotRegistered' },
        // Provider-owned messages are untrusted and may echo the credential.
        message: 'ExponentPushToken[B]',
        status: 'error',
      },
    ]);

    const channel = new PushChannel(expo as any);
    const result = await channel.deliver(ctx);

    expect(result.status).toBe('sent');
    const records = JSON.parse(result.providerMessageId!) as PushTicketRecord[];
    expect(records).toEqual([{ expoToken: 'ExponentPushToken[A]', ticketId: 'ticket-1' }]);
    expect(mockLog).toHaveBeenCalledWith(
      'Send-time error for deviceId=%s category=%s',
      'b',
      'DeviceNotRegistered',
    );
    expect(JSON.stringify(mockLog.mock.calls)).not.toContain('ExponentPushToken[B]');
  });

  it('returns all_send_failed when every ticket fails at send time', async () => {
    mockListByUserId.mockResolvedValueOnce([{ deviceId: 'a', expoToken: 'ExponentPushToken[A]' }]);

    const expo = makeExpoMock();
    expo.sendPushNotificationsAsync.mockResolvedValueOnce([
      {
        details: { error: 'DeviceNotRegistered' },
        message: 'dead',
        status: 'error',
      },
    ]);

    const channel = new PushChannel(expo as any);
    const result = await channel.deliver(ctx);

    expect(result.status).toBe('failed');
    expect(result.failedReason).toBe('all_send_failed');
  });

  it('returns rate_limited on 429 without throwing', async () => {
    mockListByUserId.mockResolvedValueOnce([{ deviceId: 'a', expoToken: 'ExponentPushToken[A]' }]);

    const expo = makeExpoMock();
    expo.sendPushNotificationsAsync.mockRejectedValueOnce(
      Object.assign(new Error('rate'), { statusCode: 429 }),
    );

    const channel = new PushChannel(expo as any);
    const result = await channel.deliver(ctx);

    expect(result).toEqual({ failedReason: 'rate_limited', status: 'failed' });
  });

  it('rethrows non-429 send errors so NotificationService can log', async () => {
    mockListByUserId.mockResolvedValueOnce([{ deviceId: 'a', expoToken: 'ExponentPushToken[A]' }]);

    const expo = makeExpoMock();
    expo.sendPushNotificationsAsync.mockRejectedValueOnce(new Error('network down'));

    const channel = new PushChannel(expo as any);
    await expect(channel.deliver(ctx)).rejects.toThrow('network down');
  });

  describe('Lobot', () => {
    const lobotCtx: PushDeliveryContext = { ...ctx, app: 'lobot', type: 'channel_direct_message' };

    it('only reads the tokens of the app the push is for', async () => {
      mockListByUserId.mockResolvedValue([]);
      const channel = new PushChannel(makeExpoMock() as any);

      await channel.deliver(ctx);
      await channel.deliver(lobotCtx);

      expect(mockListByUserId.mock.calls).toEqual([['lobehub'], ['lobot']]);
    });

    it('sends through APNs, not Expo, and forgets dead tokens', async () => {
      mockListByUserId.mockResolvedValueOnce([
        { apnsEnvironment: 'sandbox', deviceId: 'a', expoToken: 'aa' },
        { apnsEnvironment: 'production', deviceId: 'b', expoToken: 'bb' },
      ]);
      mockGetApnsConfig.mockReturnValueOnce({ keyId: 'k' });
      mockSendApnsAlert
        .mockResolvedValueOnce({ deadToken: false, ok: true })
        .mockResolvedValueOnce({ deadToken: true, ok: false, reason: 'Unregistered' });
      const expo = makeExpoMock();

      const result = await new PushChannel(expo as any).deliver(lobotCtx);

      expect(result).toEqual({ status: 'delivered' });
      expect(expo.sendPushNotificationsAsync).not.toHaveBeenCalled();
      expect(mockSendApnsAlert).toHaveBeenCalledWith(
        { keyId: 'k' },
        {
          environment: 'sandbox',
          payload: {
            aps: {
              'alert': { body: 'Your image is ready.', title: 'Image Generated' },
              'mutable-content': 1,
              'sound': 'default',
            },
            notificationId: 'notif-1',
            type: 'channel_direct_message',
            url: '/image?topic=t1',
          },
          token: 'aa',
          topic: 'com.lobehub.lobot',
        },
      );
      expect(mockDeleteTokens).toHaveBeenCalledWith({}, ['bb']);
    });

    it('lets Lobot word the alert from its own strings, keeping the text as fallback', async () => {
      mockListByUserId.mockResolvedValueOnce([{ deviceId: 'a', expoToken: 'aa' }]);
      mockGetApnsConfig.mockReturnValueOnce({ keyId: 'k' });
      mockSendApnsAlert.mockResolvedValueOnce({ deadToken: false, ok: true });

      await new PushChannel(makeExpoMock() as any).deliver({
        ...lobotCtx,
        pushPresentation: {
          localizedAlert: {
            bodyArgs: ['Bo'],
            bodyKey: '%@ accepted your contact request',
            titleKey: 'Contact request accepted',
          },
        },
      });

      expect(mockSendApnsAlert.mock.calls[0][1].payload.aps.alert).toEqual({
        'body': 'Your image is ready.',
        'loc-args': ['Bo'],
        'loc-key': '%@ accepted your contact request',
        'title': 'Image Generated',
        'title-loc-args': [],
        'title-loc-key': 'Contact request accepted',
      });
    });

    it('fails without sending when APNs is not configured', async () => {
      mockListByUserId.mockResolvedValueOnce([{ deviceId: 'a', expoToken: 'aa' }]);
      mockGetApnsConfig.mockReturnValueOnce(undefined);

      const result = await new PushChannel(makeExpoMock() as any).deliver(lobotCtx);

      expect(result).toEqual({ failedReason: 'apns_not_configured', status: 'failed' });
      expect(mockSendApnsAlert).not.toHaveBeenCalled();
    });
  });
});
