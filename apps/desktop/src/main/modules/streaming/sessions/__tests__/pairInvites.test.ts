import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { INVITE_COOLDOWN_MS, INVITE_TTL_MS, PairInvites } from '../pairInvites';

const setup = () => {
  let next = 0;
  const send = vi.fn();
  const invites = new PairInvites({
    newId: () => `invite-${++next}`,
    ownName: () => 'Studio',
    send,
  });
  return { invites, send };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('PairInvites', () => {
  it('asks another device to pair with this one', () => {
    const { invites, send } = setup();
    expect(invites.invite('air')).toEqual({ sessionId: 'invite-1' });
    expect(send).toHaveBeenCalledWith({
      kind: 'invite',
      payload: { name: 'Studio', purpose: 'pair' },
      sessionId: 'invite-1',
      targetDeviceId: 'air',
    });
  });

  it('knows the pairing that answers an invite once, from that device, within a minute', () => {
    const { invites } = setup();
    invites.invite('air');
    expect(invites.take('studio')).toBeUndefined();
    expect(invites.take('air')).toBe('invite-1');
    expect(invites.take('air')).toBeUndefined();

    invites.invite('air');
    vi.advanceTimersByTime(INVITE_TTL_MS + 1);
    expect(invites.take('air')).toBeUndefined();
  });

  it('forgets an invite withdrawn before it was answered', () => {
    const { invites } = setup();
    const { sessionId } = invites.invite('air');
    invites.withdraw(sessionId);
    expect(invites.take('air')).toBeUndefined();
    expect(invites.pending(sessionId)).toBe(false);
  });

  it('answers a pairing invite, but not another purpose, nor one device again right away', () => {
    const { invites } = setup();
    expect(invites.accept('studio', { purpose: 'stream' })).toBe(false);
    expect(invites.accept('studio', undefined)).toBe(false);
    expect(invites.accept('studio', { purpose: 'pair' })).toBe(true);
    expect(invites.accept('studio', { purpose: 'pair' })).toBe(false);
    vi.advanceTimersByTime(INVITE_COOLDOWN_MS);
    expect(invites.accept('studio', { purpose: 'pair' })).toBe(true);
  });
});
