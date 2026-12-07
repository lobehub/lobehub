import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { EMOJI_MAX_BYTES, fitEmoji } from './fit';

/** A noisy animation, hard to compress, so the fitting has real work to do. */
const animation = async (width: number, height: number, frames: number) => {
  const raw = Buffer.alloc(width * height * 4 * frames);
  for (let f = 0; f < frames; f++)
    for (let i = 0; i < width * height; i++) {
      const o = (f * width * height + i) * 4;
      const x = i % width;
      const y = Math.floor(i / width);
      raw[o] = (x * 3 + f * 20) & 255;
      raw[o + 1] = (y * 5 + f * 7) & 255;
      raw[o + 2] = ((x ^ y) + f * 13) & 255;
      raw[o + 3] = 255;
    }
  return sharp(raw, { raw: { channels: 4, height: height * frames, pageHeight: height, width } })
    .gif({ delay: Array.from({ length: frames }, () => 50), loop: 0 })
    .toBuffer();
};

describe('fitEmoji', () => {
  it('leaves an image that already fits as it is', async () => {
    const buffer = await sharp({
      create: { background: '#f00', channels: 4, height: 64, width: 64 },
    })
      .png()
      .toBuffer();
    const fitted = await fitEmoji({ buffer, fileName: 'a.png', fileType: 'image/png' });
    expect(fitted.buffer).toBe(buffer);
    expect(fitted.fileName).toBe('a.png');
  });

  it('brings an animation to a 240 px GIF, keeping every frame', async () => {
    const buffer = await animation(600, 400, 12);
    const fitted = await fitEmoji({ buffer, fileName: 'cat.webp', fileType: 'image/webp' });
    expect(fitted).toMatchObject({ animated: true, fileName: 'cat.gif', fileType: 'image/gif' });
    const meta = await sharp(fitted.buffer, { animated: true }).metadata();
    expect([meta.width, meta.pageHeight, meta.pages]).toEqual([240, 160, 12]);
    expect(fitted.buffer.length).toBeLessThanOrEqual(EMOJI_MAX_BYTES);
  }, 60_000);

  it('drops frames when the animation is still too large', async () => {
    const buffer = await animation(480, 480, 80);
    const fitted = await fitEmoji({ buffer, fileName: 'long.gif', fileType: 'image/gif' });
    const meta = await sharp(fitted.buffer, { animated: true }).metadata();
    expect(fitted.buffer.length).toBeLessThanOrEqual(EMOJI_MAX_BYTES);
    expect(meta.pages).toBeLessThan(80);
    // Each kept frame plays as long as the frames it stands for.
    expect(meta.delay?.[0]).toBe(100);
  }, 120_000);

  it('makes a large opaque still a 480 px JPEG and a transparent one a PNG', async () => {
    const opaque = await sharp({
      create: { background: '#0a0', channels: 3, height: 1024, width: 1024 },
    })
      .png()
      .toBuffer();
    const solid = await fitEmoji({ buffer: opaque, fileName: 'x.png', fileType: 'image/png' });
    expect(solid).toMatchObject({ fileType: 'image/jpeg', height: 480, width: 480 });

    const clear = await sharp({
      create: {
        background: { alpha: 0.5, b: 0, g: 0, r: 255 },
        channels: 4,
        height: 1024,
        width: 512,
      },
    })
      .png()
      .toBuffer();
    const see = await fitEmoji({ buffer: clear, fileName: 'y.png', fileType: 'image/png' });
    expect(see).toMatchObject({
      fileName: 'y.png',
      fileType: 'image/png',
      height: 480,
      width: 240,
    });
  });

  it('fits a quarter-turned photo by its upright size', async () => {
    const buffer = await sharp({
      create: { background: '#0a0', channels: 3, height: 800, width: 1200 },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const fitted = await fitEmoji({ buffer, fileName: 'p.jpg', fileType: 'image/jpeg' });
    expect(fitted).toMatchObject({ height: 480, width: 320 });
    const meta = await sharp(fitted.buffer).metadata();
    expect([meta.width, meta.height]).toEqual([320, 480]);
  });
});
