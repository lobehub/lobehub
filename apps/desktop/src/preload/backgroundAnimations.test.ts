// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

import { setupBackgroundAnimations } from './backgroundAnimations';

it('pauses only running CSS loops while unfocused, including newly started loops', () => {
  class Loop {
    effect = { getTiming: () => ({ iterations: Infinity }) };
    pause = vi.fn(() => {
      this.playState = 'paused';
    });
    play = vi.fn(() => {
      this.playState = 'running';
    });
    playState = 'running';
  }

  vi.stubGlobal('CSSAnimation', Loop);
  const running = new Loop();
  const paused = new Loop();
  paused.playState = 'paused';
  const finite = new Loop();
  finite.effect.getTiming = () => ({ iterations: 1 });
  const late = new Loop();
  const animations = [running, paused, finite];
  Object.defineProperty(document, 'getAnimations', { configurable: true, value: () => animations });
  const element = document.createElement('div');
  document.body.append(element);
  element.getAnimations = () => [late as unknown as Animation];
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  setupBackgroundAnimations();
  expect(running.pause).not.toHaveBeenCalled();
  focus.mockReturnValue(false);
  window.dispatchEvent(new Event('blur'));
  expect(running.pause).toHaveBeenCalledOnce();
  expect(finite.pause).not.toHaveBeenCalled();
  expect(paused.pause).not.toHaveBeenCalled();

  animations.push(late);
  element.dispatchEvent(new Event('animationstart', { bubbles: true }));
  expect(late.pause).toHaveBeenCalledOnce();
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event('focus'));
  expect(running.play).toHaveBeenCalledOnce();
  expect(late.play).toHaveBeenCalledOnce();
  expect(paused.play).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
