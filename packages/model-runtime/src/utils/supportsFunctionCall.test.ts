import { describe, expect, it } from 'vitest';

import { supportsFunctionCall } from './supportsFunctionCall';

describe('supportsFunctionCall', () => {
  it('follows a declared ability', () => {
    expect(supportsFunctionCall('m', { functionCall: true })).toBe(true);
    expect(supportsFunctionCall('m', { functionCall: false })).toBe(false);
  });

  it('assumes tools work when the metadata says nothing', () => {
    expect(supportsFunctionCall('gpt-4.1', {})).toBe(true);
    expect(supportsFunctionCall('my-custom-model')).toBe(true);
    expect(supportsFunctionCall('gemini-4-neon')).toBe(true);
  });

  it('keeps tools for other models that can also output images', () => {
    const imageOutputOnly = { functionCall: undefined, imageOutput: true };
    expect(supportsFunctionCall('my-drawing-agent', imageOutputOnly)).toBe(true);
  });

  it.each([
    'gemini-2.5-flash-image',
    'gemini-3-pro-image',
    'gemini-3.1-flash-image-preview',
    'gemini-nano-banana-2.1',
    'google/gemini-nano-banana-3',
  ])('offers no tools to %s, whatever its metadata says', (model) => {
    expect(supportsFunctionCall(model)).toBe(false);
    expect(supportsFunctionCall(model, { functionCall: true })).toBe(false);
  });
});
