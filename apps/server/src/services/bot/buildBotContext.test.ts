import { describe, expect, it } from 'vitest';

import { buildBotContext } from './buildBotContext';

describe('buildBotContext', () => {
  const baseParams = {
    applicationId: 'app-123',
    platform: 'discord',
    platformThreadId: 'thread-1',
  };

  it('marks sender as owner when authorUserId matches operatorUserId', () => {
    const ctx = buildBotContext({
      ...baseParams,
      authorUserId: 'user-1',
      operatorUserId: 'user-1',
    });
    expect(ctx.isOwner).toBe(true);
    expect(ctx.senderExternalUserId).toBe('user-1');
  });

  it('marks sender as NOT owner when authorUserId differs from operatorUserId', () => {
    const ctx = buildBotContext({
      ...baseParams,
      authorUserId: 'sender-2',
      operatorUserId: 'owner-1',
    });
    expect(ctx.isOwner).toBe(false);
    expect(ctx.senderExternalUserId).toBe('sender-2');
  });

  it('records a direct message and stays silent about everything else', () => {
    const owner = { ...baseParams, authorUserId: 'user-1', operatorUserId: 'user-1' };

    expect(buildBotContext({ ...owner, isDirectMessage: true }).isDirectMessage).toBe(true);
    expect(buildBotContext({ ...owner, isDirectMessage: false })).not.toHaveProperty(
      'isDirectMessage',
    );
    expect(buildBotContext(owner)).not.toHaveProperty('isDirectMessage');
  });

  it('fails closed when operatorUserId is undefined (contract)', () => {
    const ctx = buildBotContext({
      ...baseParams,
      authorUserId: 'sender-1',
      operatorUserId: undefined,
    });
    expect(ctx.isOwner).toBe(false);
  });

  it('fails closed when both operator and author are missing', () => {
    const ctx = buildBotContext({
      ...baseParams,
      authorUserId: undefined,
      operatorUserId: undefined,
    });
    expect(ctx.isOwner).toBe(false);
    expect(ctx.senderExternalUserId).toBe('');
  });

  it('fails closed when authorUserId is undefined even with operator configured', () => {
    // Without `senderExternalUserId === ''` matching `operatorUserId`,
    // a missing author must never count as the owner.
    const ctx = buildBotContext({
      ...baseParams,
      authorUserId: undefined,
      operatorUserId: 'owner-1',
    });
    expect(ctx.isOwner).toBe(false);
    expect(ctx.senderExternalUserId).toBe('');
  });

  it('does NOT match when operatorUserId is the empty string and author is missing', () => {
    // Both default to '', but an empty operator means "not configured" —
    // never trust the resulting all-empty equality.
    const ctx = buildBotContext({
      ...baseParams,
      authorUserId: undefined,
      operatorUserId: '',
    });
    expect(ctx.isOwner).toBe(false);
  });

  it('passes through platform / applicationId / platformThreadId verbatim', () => {
    const ctx = buildBotContext({
      applicationId: 'app-x',
      authorUserId: 'a',
      operatorUserId: 'a',
      platform: 'slack',
      platformThreadId: 'thread-x',
    });
    expect(ctx).toMatchObject({
      applicationId: 'app-x',
      platform: 'slack',
      platformThreadId: 'thread-x',
    });
  });

  describe('device list', () => {
    it('trusts a listed sender who is not the owner', () => {
      const ctx = buildBotContext({
        ...baseParams,
        authorUserId: 'friend-1',
        deviceAllowlist: ['friend-1'],
        operatorUserId: 'owner-1',
      });
      expect(ctx.isOwner).toBe(false);
      expect(ctx.isDeviceTrusted).toBe(true);
    });

    it('does not trust a sender missing from the list', () => {
      const ctx = buildBotContext({
        ...baseParams,
        authorUserId: 'stranger',
        deviceAllowlist: ['friend-1'],
        operatorUserId: 'owner-1',
      });
      expect(ctx.isDeviceTrusted).toBeUndefined();
    });

    it('does not trust an unknown sender, even with an empty ID on the list', () => {
      const ctx = buildBotContext({
        ...baseParams,
        authorUserId: undefined,
        deviceAllowlist: [''],
        operatorUserId: 'owner-1',
      });
      expect(ctx.isDeviceTrusted).toBeUndefined();
    });

    it('leaves the owner marked as owner only', () => {
      const ctx = buildBotContext({
        ...baseParams,
        authorUserId: 'owner-1',
        deviceAllowlist: ['owner-1'],
        operatorUserId: 'owner-1',
      });
      expect(ctx.isOwner).toBe(true);
      expect(ctx.isDeviceTrusted).toBeUndefined();
    });
  });

  describe('device channel scope', () => {
    it('marks a restricted channel on the context', () => {
      const ctx = buildBotContext({
        ...baseParams,
        authorUserId: undefined,
        deviceChannelRestricted: true,
        operatorUserId: undefined,
      });
      expect(ctx.isDeviceChannelRestricted).toBe(true);
    });

    it('omits the flag when the channel is allowed or no scope is configured', () => {
      expect(
        buildBotContext({
          ...baseParams,
          authorUserId: undefined,
          deviceChannelRestricted: false,
          operatorUserId: undefined,
        }),
      ).not.toHaveProperty('isDeviceChannelRestricted');
      expect(
        buildBotContext({ ...baseParams, authorUserId: undefined, operatorUserId: undefined }),
      ).not.toHaveProperty('isDeviceChannelRestricted');
    });
  });

  describe('device channel grant', () => {
    it('grants a sender who is not the owner in a granted channel', () => {
      const ctx = buildBotContext({
        ...baseParams,
        authorUserId: 'team-mate',
        deviceChannelGranted: true,
        operatorUserId: 'owner-1',
      });
      expect(ctx.isOwner).toBe(false);
      expect(ctx.isDeviceChannelGranted).toBe(true);
    });

    it('does not grant an unknown sender', () => {
      const ctx = buildBotContext({
        ...baseParams,
        authorUserId: undefined,
        deviceChannelGranted: true,
        operatorUserId: 'owner-1',
      });
      expect(ctx).not.toHaveProperty('isDeviceChannelGranted');
    });

    it('leaves the owner marked as owner only', () => {
      const ctx = buildBotContext({
        ...baseParams,
        authorUserId: 'owner-1',
        deviceChannelGranted: true,
        operatorUserId: 'owner-1',
      });
      expect(ctx.isOwner).toBe(true);
      expect(ctx).not.toHaveProperty('isDeviceChannelGranted');
    });
  });
});
