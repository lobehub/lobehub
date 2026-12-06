import { describe, expect, it } from 'vitest';

import { createStreamBaseGuard, toStreamRetryMetadata } from './streamContinuity';

describe('createStreamBaseGuard', () => {
  it('renders every chunk on a handler that saw the run from its start', () => {
    const guard = createStreamBaseGuard();

    expect(guard.known).toBe(true);
    expect(guard.blocks({ chunkType: 'text', content: 'hi' } as any)).toBe(false);
    expect(guard.blocks({ chunkType: 'tools_calling', toolsCalling: [] } as any)).toBe(false);
  });

  it('holds back plain deltas and tool calls until a stream_start opens the step', () => {
    const guard = createStreamBaseGuard(true);

    expect(guard.blocks({ chunkType: 'text', content: 'tail' } as any)).toBe(true);
    expect(guard.blocks({ chunkType: 'reasoning', reasoning: 'tail' } as any)).toBe(true);
    expect(guard.blocks({ chunkType: 'tools_calling', toolsCalling: [] } as any)).toBe(true);

    guard.open();

    expect(guard.known).toBe(true);
    expect(guard.blocks({ chunkType: 'text', content: 'live' } as any)).toBe(false);
  });

  // `replace` / `splice` snapshots (hetero producers) carry their own base.
  it('lets sequenced snapshots through while waiting', () => {
    const guard = createStreamBaseGuard(true);

    expect(
      guard.blocks({
        chunkType: 'text',
        content: 'whole text',
        snapshotMode: 'replace',
        snapshotSeq: 3,
      } as any),
    ).toBe(false);
    expect(
      guard.blocks({
        chunkType: 'text',
        content: 'suffix',
        snapshotMode: 'splice',
        snapshotOffset: 4,
        snapshotSeq: 4,
      } as any),
    ).toBe(false);
  });

  it('reads the persisted rows once per gap, and for each pending-tool announcement', () => {
    const guard = createStreamBaseGuard(true);
    const delta = { chunkType: 'text', content: 'x' } as any;

    expect(guard.takeRefetch(delta)).toBe(true);
    expect(guard.takeRefetch(delta)).toBe(false);
    expect(
      guard.takeRefetch({ chunkType: 'tools_calling', toolMessageIds: { c1: 'm1' } } as any),
    ).toBe(true);

    guard.open();
    expect(guard.takeRefetch(delta)).toBe(true);
  });
});

describe('toStreamRetryMetadata', () => {
  it('maps the stream_retry payload to operation metadata', () => {
    expect(
      toStreamRetryMetadata({
        attempt: 3,
        delayMs: 2000,
        errorType: 'ProviderBizError',
        maxAttempts: 6,
      }),
    ).toEqual({ attempt: 3, delayMs: 2000, error: 'ProviderBizError', maxAttempts: 6 });
    expect(toStreamRetryMetadata(undefined)).toEqual({
      attempt: undefined,
      delayMs: undefined,
      error: undefined,
      maxAttempts: undefined,
    });
  });
});
