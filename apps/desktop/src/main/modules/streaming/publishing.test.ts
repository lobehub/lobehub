import { describe, expect, it } from 'vitest';

import { publishesDesktop, WIN_STREAM_FLAG } from './publishing';

// `has` looks at the native binding's own exports: the display stream is its VideoStream class.
const addon = (supported: boolean, exports: string[] = ['VideoStream']) => ({
  has: (name: string) => supported && exports.includes(name),
  isSupported: () => supported,
});

describe('publishesDesktop', () => {
  it('is true on a Mac', () => {
    expect(publishesDesktop('darwin', {}, addon(false))).toBe(true);
  });

  it('is false on Windows until the switch is on', () => {
    expect(publishesDesktop('win32', {}, addon(true))).toBe(false);
    expect(publishesDesktop('win32', { [WIN_STREAM_FLAG]: '0' }, addon(true))).toBe(false);
  });

  it('is true on Windows with the switch on and an addon that can stream the display', () => {
    expect(publishesDesktop('win32', { [WIN_STREAM_FLAG]: '1' }, addon(true))).toBe(true);
  });

  it('stays false on Windows when the shell lacks the addon or its display stream', () => {
    expect(publishesDesktop('win32', { [WIN_STREAM_FLAG]: '1' }, addon(false))).toBe(false);
    expect(publishesDesktop('win32', { [WIN_STREAM_FLAG]: '1' }, addon(true, []))).toBe(false);
  });

  it('is false, without throwing, on a shell whose addon predates has()', () => {
    const old = { isSupported: () => true };
    expect(publishesDesktop('win32', { [WIN_STREAM_FLAG]: '1' }, old as never)).toBe(false);
  });

  it('is false on Linux', () => {
    expect(publishesDesktop('linux', { [WIN_STREAM_FLAG]: '1' }, addon(true))).toBe(false);
  });
});
