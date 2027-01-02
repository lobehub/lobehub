import { afterEach, describe, expect, it, vi } from 'vitest';

import { galleryStep, stepLightboxFromChrome, subscribeGalleryKeys } from './galleryKeys';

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

  it('ignores hovered background galleries while a modal dialog holds focus', () => {
    const gallery = document.createElement('div');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const close = document.createElement('button');
    dialog.append(close);
    document.body.append(gallery, dialog);

    const stepGallery = vi.fn();
    cleanups.push(
      subscribeGalleryKeys({ isHovered: () => true, root: () => gallery, step: stepGallery }),
    );

    close.focus();
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'ArrowRight',
    });
    close.dispatchEvent(event);

    expect(stepGallery).not.toHaveBeenCalled();
  });

  it('routes unhandled arrow keys from lightbox chrome buttons without double-stepping', () => {
    const viewer = document.createElement('div');
    viewer.className = 'lobe-image-viewer-content';
    viewer.setAttribute('role', 'dialog');
    viewer.setAttribute('aria-modal', 'true');

    const prev = document.createElement('button');
    prev.className = 'lobe-image-viewer-nav-prev';
    prev.disabled = true;

    const next = document.createElement('button');
    next.className = 'lobe-image-viewer-nav-next';

    const onPrev = vi.fn();
    const onNext = vi.fn();
    prev.addEventListener('click', onPrev);
    next.addEventListener('click', onNext);

    viewer.append(prev, next);
    document.body.append(viewer);

    next.focus();
    const right = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'ArrowRight',
    });
    Object.defineProperty(right, 'target', { value: next });
    expect(stepLightboxFromChrome(right)).toBe(true);
    expect(right.defaultPrevented).toBe(true);
    expect(onNext).toHaveBeenCalledTimes(1);

    // Disabled boundary button still consumes the key so it does not leak.
    const left = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'ArrowLeft',
    });
    Object.defineProperty(left, 'target', { value: next });
    expect(stepLightboxFromChrome(left)).toBe(true);
    expect(left.defaultPrevented).toBe(true);
    expect(onPrev).not.toHaveBeenCalled();

    // Already handled by the lightbox itself -> do not click again.
    const handled = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'ArrowRight',
    });
    handled.preventDefault();
    Object.defineProperty(handled, 'target', { value: next });
    expect(stepLightboxFromChrome(handled)).toBe(false);
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});
