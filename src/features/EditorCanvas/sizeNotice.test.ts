import { describe, expect, it } from 'vitest';

import { formatDocumentBytes, getSizeBannerVariant, resolveSizeNotice } from './sizeNotice';

const KB = 1024;
const LIMIT = 512 * KB;

describe('resolveSizeNotice', () => {
  it('shows nothing before a save reported the size', () => {
    expect(resolveSizeNotice({})).toBeUndefined();
  });

  it('shows nothing under 80% or without a limit', () => {
    expect(
      resolveSizeNotice({ size: { bodyBytes: 100 * KB, limit: LIMIT, state: 'ok' } }),
    ).toBeUndefined();
    expect(
      resolveSizeNotice({ size: { bodyBytes: 100 * KB, limit: null, state: 'ok' } }),
    ).toBeUndefined();
  });

  it('reports usage from 80% of the limit', () => {
    expect(
      resolveSizeNotice({
        size: { bodyBytes: 410 * KB, limit: LIMIT, plan: 'free', state: 'warn' },
      }),
    ).toMatchObject({
      bodyBytes: 410 * KB,
      kind: 'warn',
      limit: LIMIT,
      percent: 80,
      plan: 'free',
      refused: false,
    });
  });

  it('reports how much room the grace still leaves', () => {
    const bodyBytes = Math.round(LIMIT * 1.02);
    expect(resolveSizeNotice({ size: { bodyBytes, limit: LIMIT, state: 'grace' } })).toMatchObject({
      kind: 'grace',
      percent: 102,
      refused: false,
      remaining: Math.floor(LIMIT * 1.1) - bodyBytes,
    });
  });

  // "100%" would read as "at the limit" while the page is already past it.
  it('never reads 100% once the page is past the limit', () => {
    expect(
      resolveSizeNotice({ size: { bodyBytes: LIMIT + 1, limit: LIMIT, state: 'grace' } })?.percent,
    ).toBe(101);
  });

  // A save that did not grow the page still lands past 110%.
  it('is blocked but saved when the server stored a page past the grace', () => {
    expect(
      resolveSizeNotice({ size: { bodyBytes: 580 * KB, limit: LIMIT, state: 'blocked' } }),
    ).toMatchObject({ kind: 'blocked', percent: 113, refused: false, remaining: 0 });
  });

  it('is blocked and unsaved when the last save was refused, whatever the last stored size', () => {
    expect(
      resolveSizeNotice({
        refusal: { bodyBytes: 580 * KB, limit: LIMIT, plan: 'free' },
        size: { bodyBytes: 400 * KB, limit: LIMIT, state: 'ok' },
      }),
    ).toMatchObject({ bodyBytes: 580 * KB, kind: 'blocked', plan: 'free', refused: true });
  });
});

describe('getSizeBannerVariant', () => {
  const notice = (size: Parameters<typeof resolveSizeNotice>[0]) => resolveSizeNotice(size);

  // At 80% the header's usage pill says it; a banner over the body would interrupt.
  it('keeps the body clear below the limit', () => {
    expect(
      getSizeBannerVariant(
        notice({ size: { bodyBytes: 0.85 * LIMIT, limit: LIMIT, state: 'warn' } }),
      ),
    ).toBeUndefined();
    expect(getSizeBannerVariant(undefined)).toBeUndefined();
  });

  it('warns in the grace', () => {
    expect(
      getSizeBannerVariant(
        notice({ size: { bodyBytes: 1.02 * LIMIT, limit: LIMIT, state: 'grace' } }),
      ),
    ).toBe('grace');
  });

  it('says the changes are not saved only when a save was refused', () => {
    expect(
      getSizeBannerVariant(notice({ refusal: { bodyBytes: 1.13 * LIMIT, limit: LIMIT } })),
    ).toBe('refused');
    expect(
      getSizeBannerVariant(
        notice({ size: { bodyBytes: 1.13 * LIMIT, limit: LIMIT, state: 'blocked' } }),
      ),
    ).toBe('saved');
  });
});

describe('getSizeBannerVariant in a room', () => {
  // A blocked room takes no edit; the page leaves it to be trimmed alone.
  it('offers leaving the room to trim the page once it is blocked', () => {
    const notice = resolveSizeNotice({
      size: { bodyBytes: 1.13 * LIMIT, limit: LIMIT, state: 'blocked' },
    });
    expect(getSizeBannerVariant(notice, { canLeaveRoom: true, room: true })).toBe('room');
  });

  // Without large documents the page cannot be edited outside the room.
  it('only offers the upgrade when the page cannot leave the room', () => {
    const notice = resolveSizeNotice({
      size: { bodyBytes: 1.13 * LIMIT, limit: LIMIT, state: 'blocked' },
    });
    expect(getSizeBannerVariant(notice, { room: true })).toBe('roomReadOnly');
  });

  it('warns in the grace like a stored page', () => {
    const notice = resolveSizeNotice({
      size: { bodyBytes: 1.02 * LIMIT, limit: LIMIT, state: 'grace' },
    });
    expect(getSizeBannerVariant(notice, { room: true })).toBe('grace');
  });
});

describe('formatDocumentBytes', () => {
  it('rounds kilobytes and keeps one decimal of megabytes', () => {
    expect(formatDocumentBytes(LIMIT, 'en-US')).toBe('512 KB');
    expect(formatDocumentBytes(410 * KB + 300, 'en-US')).toBe('410 KB');
    expect(formatDocumentBytes(5 * KB * KB, 'en-US')).toBe('5 MB');
    expect(formatDocumentBytes(5.25 * KB * KB, 'en-US')).toBe('5.3 MB');
    expect(formatDocumentBytes(900, 'en-US')).toBe('900 B');
  });

  // "4 KB, over the 4 KB limit" says nothing: small sizes keep a decimal.
  it('keeps one decimal under 10 KB', () => {
    expect(formatDocumentBytes(3600, 'en-US')).toBe('3.5 KB');
    expect(formatDocumentBytes(4391, 'en-US')).toBe('4.3 KB');
    expect(formatDocumentBytes(4096, 'en-US')).toBe('4 KB');
  });
});
