/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VLIST_CLASS_NAME } from '../ChatList/constants';
import {
  animateSteerBubble,
  beginSteerTransition,
  isSteerTransitionActive,
} from './steerTransition';

const setup = () => {
  const list = document.createElement('div');
  list.className = VLIST_CLASS_NAME;
  const source = document.createElement('button');
  const bubble = (data: Record<string, string>) => {
    const node = document.createElement('div');
    const animation = { currentTime: 0 };
    const animate = vi.fn(() => animation);
    Object.assign(node.dataset, data);
    Object.assign(node, { animate });
    list.append(node);
    animateSteerBubble(node);
    return { animate, animation };
  };
  return { bubble, list, source };
};

describe('Queue tray to conversation', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('continues one transition across withdrawal and restart only in the originating list', () => {
    vi.useFakeTimers();
    const { bubble, list, source } = setup();
    const transition = beginSteerTransition(list, source, 'queued');
    expect(bubble({ queuedSteer: 'queued' }).animate).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60);
    transition?.onPreview('message');
    const pending = bubble({ messageId: 'message' });
    expect(pending.animate).toHaveBeenCalledOnce();
    expect(pending.animation.currentTime).toBeGreaterThan(0);
    expect(bubble({ messageId: 'older' }).animate).not.toHaveBeenCalled();
    expect(setup().bubble({ messageId: 'message' }).animate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(bubble({ messageId: 'message' }).animation.currentTime).toBeGreaterThan(
      pending.animation.currentTime,
    );
    vi.advanceTimersByTime(1000);
    expect(bubble({ messageId: 'message' }).animate).not.toHaveBeenCalled();
    expect(isSteerTransitionActive(list)).toBe(true);
    transition?.finish();
    vi.advanceTimersByTime(1000);
    expect(isSteerTransitionActive(list)).toBe(false);
  });

  it('respects reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { bubble, list, source } = setup();
    beginSteerTransition(list, source, 'queued');
    expect(bubble({ queuedSteer: 'queued' }).animate).not.toHaveBeenCalled();
  });
});
