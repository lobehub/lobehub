import { describe, expect, it } from 'vitest';

import { supportsFunctionCall } from './supportsFunctionCall';

describe('supportsFunctionCall', () => {
  it('follows a declared ability', () => {
    expect(supportsFunctionCall('m', { functionCall: true, imageOutput: true })).toBe(true);
    expect(supportsFunctionCall('m', { functionCall: false })).toBe(false);
  });

  it('assumes tools work when the metadata says nothing', () => {
    expect(supportsFunctionCall('gpt-4.1', {})).toBe(true);
    expect(supportsFunctionCall('my-custom-model')).toBe(true);
    expect(supportsFunctionCall('gemini-4-neon')).toBe(true);
  });

  it('offers no tools to image-output models, with or without a card', () => {
    expect(supportsFunctionCall('gemini-nano-banana-2.1', { imageOutput: true })).toBe(false);
    expect(supportsFunctionCall('gemini-3-pro-image')).toBe(false);
    expect(supportsFunctionCall('gemini-3.1-flash-image-preview')).toBe(false);
  });
});
