/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  hasHomeComposerHandoff,
  HOME_COMPOSER_ATTRIBUTE,
  markHomeComposerHandoff,
  playHomeComposerHandoff,
} from './composerHandoff';

const rect = (top: number, height: number) =>
  ({ bottom: top + height, height, left: 0, right: 0, top, width: 0, x: 0, y: top }) as DOMRect;

const element = (top: number, height: number) => {
  const node = document.createElement('div');
  node.getBoundingClientRect = () => rect(top, height);
  node.animate = vi.fn() as unknown as HTMLElement['animate'];
  return node;
};

const mountHomeComposer = (top: number, height: number) => {
  const node = element(top, height);
  node.setAttribute(HOME_COMPOSER_ATTRIBUTE, '');
  document.body.append(node);
  return node;
};

const setReducedMotion = (reduce: boolean) => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: reduce }) as typeof window.matchMedia;
};

describe('Home composer handoff', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setReducedMotion(false);
  });

  afterEach(() => {
    // Drain any handoff a test left behind.
    playHomeComposerHandoff(element(0, 0));
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('slides the conversation composer down from where Home had it, bottoms aligned', () => {
    mountHomeComposer(300, 180);
    markHomeComposerHandoff();
    const composer = element(800, 120);
    const content = element(0, 800);

    playHomeComposerHandoff(composer, content);

    // Home's bottom edge was at 480, the docked composer's is at 920.
    expect(composer.animate).toHaveBeenCalledWith(
      [{ transform: 'translateY(-440px)' }, { transform: 'translateY(0)' }],
      expect.objectContaining({ duration: expect.any(Number) }),
    );
    expect(content.animate).toHaveBeenCalledWith(
      [{ opacity: 0 }, { opacity: 1 }],
      expect.anything(),
    );
  });

  it('plays once: a later conversation does not replay it', () => {
    mountHomeComposer(300, 180);
    markHomeComposerHandoff();
    playHomeComposerHandoff(element(800, 120));

    const next = element(800, 120);
    playHomeComposerHandoff(next);

    expect(hasHomeComposerHandoff()).toBe(false);
    expect(next.animate).not.toHaveBeenCalled();
  });

  it('drops a handoff whose conversation never mounted in time', () => {
    mountHomeComposer(300, 180);
    markHomeComposerHandoff();
    vi.advanceTimersByTime(5000);
    const composer = element(800, 120);

    playHomeComposerHandoff(composer);

    expect(composer.animate).not.toHaveBeenCalled();
  });

  it('jumps straight to the docked composer when the system reduces motion', () => {
    setReducedMotion(true);
    mountHomeComposer(300, 180);
    markHomeComposerHandoff();
    const composer = element(800, 120);

    playHomeComposerHandoff(composer);

    expect(composer.animate).not.toHaveBeenCalled();
    expect(hasHomeComposerHandoff()).toBe(false);
  });

  it('does nothing when Home has no composer on screen', () => {
    markHomeComposerHandoff();

    expect(hasHomeComposerHandoff()).toBe(false);
  });
});
