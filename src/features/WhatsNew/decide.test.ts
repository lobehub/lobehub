import { describe, expect, it } from 'vitest';

import { decideWhatsNew } from './decide';

describe('decideWhatsNew', () => {
  it('waits until user state is ready', () => {
    expect(
      decideWhatsNew({ hasConversation: true, ready: false, relevant: { a: true }, seen: [] }),
    ).toEqual({ markSeen: [], show: [] });
  });

  it('shows unseen relevant items to a returning user', () => {
    expect(
      decideWhatsNew({ hasConversation: true, ready: true, relevant: { a: true }, seen: [] }),
    ).toEqual({ markSeen: [], show: ['a'] });
  });

  it('acknowledges items that do not apply without showing them', () => {
    expect(
      decideWhatsNew({
        hasConversation: true,
        ready: true,
        relevant: { a: true, b: false },
        seen: [],
      }),
    ).toEqual({ markSeen: ['b'], show: ['a'] });
  });

  it('never shows an item twice', () => {
    expect(
      decideWhatsNew({ hasConversation: true, ready: true, relevant: { a: true }, seen: ['a'] }),
    ).toEqual({ markSeen: [], show: [] });
  });

  it('acknowledges every pending item for a newcomer instead of showing it', () => {
    expect(
      decideWhatsNew({
        hasConversation: false,
        ready: true,
        relevant: { a: true, b: false },
        seen: [],
      }),
    ).toEqual({ markSeen: ['a', 'b'], show: [] });
  });

  it('shows items marked includeNewUsers to newcomers while silently acknowledging others', () => {
    expect(
      decideWhatsNew({
        hasConversation: false,
        includeNewUsers: { b: true, c: true },
        ready: true,
        relevant: { a: true, b: true, c: false },
        seen: [],
      }),
    ).toEqual({ markSeen: ['a', 'c'], show: ['b'] });
  });

  describe('registeredBefore', () => {
    const cutoff = Date.parse('2026-12-01T00:00:00+08:00');

    it('shows the item to an account created before the cutoff', () => {
      expect(
        decideWhatsNew({
          createdAt: cutoff - 1,
          hasConversation: true,
          ready: true,
          registeredBefore: { a: cutoff },
          relevant: { a: true },
          seen: [],
        }),
      ).toEqual({ markSeen: [], show: ['a'] });
    });

    it('acknowledges the item silently for an account created on or after the cutoff', () => {
      expect(
        decideWhatsNew({
          createdAt: cutoff,
          hasConversation: true,
          ready: true,
          registeredBefore: { a: cutoff, b: cutoff },
          relevant: { a: true, b: false },
          seen: [],
        }),
      ).toEqual({ markSeen: ['a', 'b'], show: [] });
    });

    it('overrides includeNewUsers for accounts created after the cutoff', () => {
      expect(
        decideWhatsNew({
          createdAt: cutoff + 1,
          hasConversation: false,
          includeNewUsers: { a: true },
          ready: true,
          registeredBefore: { a: cutoff },
          relevant: { a: true },
          seen: [],
        }),
      ).toEqual({ markSeen: ['a'], show: [] });
    });

    it('leaves the item undecided until the creation time is known', () => {
      expect(
        decideWhatsNew({
          hasConversation: true,
          ready: true,
          registeredBefore: { a: cutoff },
          relevant: { a: true, b: true },
          seen: [],
        }),
      ).toEqual({ markSeen: [], show: ['b'] });
    });
  });
});
