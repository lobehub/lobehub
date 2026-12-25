import { describe, expect, it } from 'vitest';

import { grantSourceAfterRevoke, takeOverGrantSource } from './requestGrantSource';

const card = { channelId: 'chn_card', messageId: 'msg_card', type: 'card' as const };
const request = (grantId: string) => ({
  channelId: 'chn_group',
  grantId,
  type: 'request' as const,
});

describe('takeOverGrantSource', () => {
  it('keeps the card grant an approval takes over, and carries it to the next approval', () => {
    const first = takeOverGrantSource(request('grant-1'), card);
    expect(first).toEqual({ ...request('grant-1'), card });
    expect(takeOverGrantSource(request('grant-2'), first)).toEqual({ ...request('grant-2'), card });
  });

  it('adds nothing over a request grant without a card, or no grant', () => {
    expect(takeOverGrantSource(request('grant-2'), request('grant-1'))).toEqual(request('grant-2'));
    expect(takeOverGrantSource(request('grant-1'), undefined)).toEqual(request('grant-1'));
  });
});

describe('grantSourceAfterRevoke', () => {
  it('hands the grant to another standing approval, keeping the card', () => {
    expect(
      grantSourceAfterRevoke(
        { ...request('grant-2'), allChannels: true, card },
        { channelId: 'chn_other', grantId: 'grant-1' },
      ),
    ).toEqual({
      outcome: 'handed_over',
      source: { card, channelId: 'chn_other', grantId: 'grant-1', type: 'request' },
    });
  });

  it('hands over without a card when the live grant is a direct card grant', () => {
    expect(grantSourceAfterRevoke(card, { channelId: 'chn_other', grantId: 'grant-1' })).toEqual({
      outcome: 'handed_over',
      source: { channelId: 'chn_other', grantId: 'grant-1', type: 'request' },
    });
  });

  it('gives the card back when no other approval stands, and withdraws without one', () => {
    expect(grantSourceAfterRevoke({ ...request('grant-1'), card }, undefined)).toEqual({
      outcome: 'card_restored',
      source: card,
    });
    expect(grantSourceAfterRevoke(request('grant-1'), undefined)).toEqual({ outcome: 'withdrawn' });
  });
});
