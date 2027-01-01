import { describe, expect, it } from 'vitest';

import { galleryStep } from './galleryKeys';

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
