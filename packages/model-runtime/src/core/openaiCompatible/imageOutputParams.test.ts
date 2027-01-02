import { describe, expect, it } from 'vitest';

import {
  applyImageOutputParams,
  GIF_EDIT_UNSUPPORTED_MESSAGE,
  resolveImageOutputMimeType,
} from './imageOutputParams';

describe('applyImageOutputParams', () => {
  it('renames GIF output controls to Images API fields', () => {
    const input: Record<string, any> = {
      background: 'transparent',
      frameCount: 12,
      frameDurationMs: 120,
      outputFormat: 'gif',
      prompt: 'a cat',
    };

    applyImageOutputParams(input, { isImageEdit: false, model: 'gpt-image-2.6-flare' });

    expect(input).toEqual({
      frame_count: 12,
      frame_duration_ms: 120,
      output_format: 'gif',
      prompt: 'a cat',
    });
  });

  it.each(['auto', 'opaque'])('preserves %s backgrounds for other GIF models', (background) => {
    const input = { background, output_format: 'gif', size: '1024x1024' };

    applyImageOutputParams(input, { isImageEdit: false, model: 'custom-gif-model' });

    expect(input).toEqual({ background, output_format: 'gif' });
  });

  it.each([
    ['custom-image-model', 'vendor-deployment', true],
    ['gpt-image-1', 'gpt-image-1', true],
    ['gpt-image-2.5-flare', 'image-deployment', false],
    ['image-alias', 'gpt-image-2.5-sunburst', false],
    ['gpt-image-2.6-sunburst', 'image-deployment', false],
    ['image-alias', 'gpt-image-2.6-flare', false],
  ] as const)('handles auto PNG background for %s mapped to %s', (model, requestModel, keep) => {
    const input = { background: 'auto', outputFormat: 'png' };

    applyImageOutputParams(input, { isImageEdit: false, model, requestModel });

    if (keep) expect(input).toHaveProperty('background', 'auto');
    else expect(input).not.toHaveProperty('background');
  });

  it('drops frame fields when the output is not a GIF', () => {
    const input: Record<string, any> = {
      background: 'transparent',
      frameCount: 9,
      frameDurationMs: 200,
      outputFormat: 'png',
    };

    applyImageOutputParams(input, { isImageEdit: true, model: 'gpt-image-2.6-flare' });

    expect(input).toEqual({ background: 'transparent', output_format: 'png' });
  });

  it('drops frame fields when no output format is requested', () => {
    const input: Record<string, any> = { frameCount: 9, prompt: 'p' };

    applyImageOutputParams(input, { isImageEdit: false, model: 'gpt-image-2.6-flare' });

    expect(input).toEqual({ prompt: 'p' });
  });

  it.each([
    ['gif', { frame_count: 9, output_format: 'gif' }],
    ['png', { output_format: 'png', size: '1024x1024' }],
  ])('leaves the frame size to the API only for a GIF (%s)', (format, expected) => {
    const input: Record<string, any> = { frameCount: 9, outputFormat: format, size: '1024x1024' };

    applyImageOutputParams(input, { isImageEdit: false, model: 'gpt-image-2.6-flare' });

    expect(input).toEqual(expected);
  });

  it('rejects GIF output on the edit endpoint', () => {
    expect(() =>
      applyImageOutputParams(
        { outputFormat: 'gif' },
        { isImageEdit: true, model: 'gpt-image-2.6-flare' },
      ),
    ).toThrowError(GIF_EDIT_UNSUPPORTED_MESSAGE);
  });
});

describe('resolveImageOutputMimeType', () => {
  it('prefers the format reported by the response', () => {
    expect(resolveImageOutputMimeType('gif', 'png')).toBe('image/gif');
  });

  it('falls back to the requested format, then PNG', () => {
    expect(resolveImageOutputMimeType(undefined, 'webp')).toBe('image/webp');
    expect(resolveImageOutputMimeType(undefined, undefined)).toBe('image/png');
    expect(resolveImageOutputMimeType('unknown', null)).toBe('image/png');
  });
});
