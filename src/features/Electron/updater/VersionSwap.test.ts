import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useSwapPulse, useSwapText } from './VersionSwap';

describe('useSwapText', () => {
  it('keeps the outgoing version next to the incoming one until its exit animation ends', () => {
    const { result, rerender } = renderHook(({ text }) => useSwapText(text), {
      initialProps: { text: '2.3.13-canary.2' },
    });
    expect(result.current).toMatchObject({ current: '2.3.13-canary.2', outgoing: null });

    rerender({ text: '2.3.13-canary.3' });
    expect(result.current).toMatchObject({
      current: '2.3.13-canary.3',
      outgoing: '2.3.13-canary.2',
    });

    act(() => result.current.onOutgoingEnd());
    expect(result.current).toMatchObject({ current: '2.3.13-canary.3', outgoing: null });
  });

  it('does not animate when the text stays the same', () => {
    const { result, rerender } = renderHook(({ text }) => useSwapText(text), {
      initialProps: { text: '2.3.13-canary.2' },
    });
    rerender({ text: '2.3.13-canary.2' });
    expect(result.current.outgoing).toBeNull();
  });
});

describe('useSwapPulse', () => {
  it('pulses when a pending update is replaced by another version', () => {
    const { result, rerender } = renderHook(({ version }) => useSwapPulse(version), {
      initialProps: { version: '2.3.13-canary.2' as string | null },
    });
    expect(result.current.className).toBeUndefined();

    rerender({ version: '2.3.13-canary.3' });
    expect(result.current.className).toEqual(expect.any(String));
  });

  it('does not pulse when the first update appears or the toast clears', () => {
    const { result, rerender } = renderHook(({ version }) => useSwapPulse(version), {
      initialProps: { version: null as string | null },
    });
    rerender({ version: '2.3.13-canary.2' });
    expect(result.current.className).toBeUndefined();

    rerender({ version: null });
    expect(result.current.className).toBeUndefined();
  });

  it('stops pulsing when the container animation ends, ignoring animations of its children', () => {
    const { result, rerender } = renderHook(({ version }) => useSwapPulse(version), {
      initialProps: { version: '2.3.13-canary.2' as string | null },
    });
    rerender({ version: '2.3.13-canary.3' });

    const container = document.createElement('div');
    const child = document.createElement('span');
    container.append(child);
    act(() => result.current.onAnimationEnd({ currentTarget: container, target: child } as any));
    expect(result.current.className).toEqual(expect.any(String));

    act(() =>
      result.current.onAnimationEnd({ currentTarget: container, target: container } as any),
    );
    expect(result.current.className).toBeUndefined();
  });
});
