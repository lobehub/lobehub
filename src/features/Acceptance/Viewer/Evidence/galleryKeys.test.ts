import { afterEach, describe, expect, it, vi } from 'vitest';

import { galleryStep, subscribeGalleryKeys } from './galleryKeys';

const key = (init: Partial<Parameters<typeof galleryStep>[0]>) => ({
  altKey: false,
  ctrlKey: false,
  defaultPrevented: false,
  key: '',
  metaKey: false,
  shiftKey: false,
  target: null,
  ...init,
});

describe('galleryStep', () => {
  it('steps back and forward with the arrow keys', () => {
    expect(galleryStep(key({ key: 'ArrowLeft' }))).toBe(-1);
    expect(galleryStep(key({ key: 'ArrowRight' }))).toBe(1);
  });

  it('ignores other keys and modified chords', () => {
    expect(galleryStep(key({ key: 'ArrowUp' }))).toBe(0);
    expect(galleryStep(key({ key: 'ArrowRight', metaKey: true }))).toBe(0);
    expect(galleryStep(key({ key: 'ArrowLeft', shiftKey: true }))).toBe(0);
  });

  it('leaves the arrows to a comment being typed', () => {
    expect(galleryStep(key({ key: 'ArrowLeft', target: document.createElement('textarea') }))).toBe(
      0,
    );
  });

  it('leaves a key another handler already took', () => {
    expect(galleryStep(key({ defaultPrevented: true, key: 'ArrowRight' }))).toBe(0);
  });
});

describe('subscribeGalleryKeys', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    document.body.innerHTML = '';
  });

  it('prefers the focused gallery over an earlier hovered gallery', () => {
    const first = document.createElement('div');
    const second = document.createElement('div');
    const button = document.createElement('button');
    second.append(button);
    document.body.append(first, second);

    const stepFirst = vi.fn();
    const stepSecond = vi.fn();

    cleanups.push(
      subscribeGalleryKeys({ isHovered: () => true, root: () => first, step: stepFirst }),
      subscribeGalleryKeys({ isHovered: () => false, root: () => second, step: stepSecond }),
    );

    button.focus();
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'ArrowRight',
    });
    button.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(stepFirst).not.toHaveBeenCalled();
    expect(stepSecond).toHaveBeenCalledWith(1);
  });
});
