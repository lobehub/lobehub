// @vitest-environment node
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FileService } from '@/server/services/file';

import { GenerationService } from './index';

vi.mock('@/server/services/file');
vi.mock('@/database/models/generationTopic');

const toDataUri = async (image: sharp.Sharp) =>
  `data:image/png;base64,${(await image.png().toBuffer()).toString('base64')}`;

/** Opaque 4x4 plate in one color. */
const plate = (r: number, g: number, b: number) =>
  sharp({ create: { background: { alpha: 1, b, g, r }, channels: 4, height: 4, width: 4 } });

/** Transparent 4x4 canvas with one opaque pixel at (x, y). */
const pixelLayer = (x: number, y: number, size = 4) =>
  sharp({
    create: { background: { alpha: 0, b: 0, g: 0, r: 0 }, channels: 4, height: size, width: size },
  }).composite([
    {
      input: { create: { background: '#00ff00', channels: 4, height: 1, width: 1 } },
      left: x,
      top: y,
    },
  ]);

const pixelAt = async (buffer: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * info.channels;
  return [...data.subarray(offset, offset + 3)];
};

describe('GenerationService.uploadLayersForGeneration', () => {
  let deleteFiles: ReturnType<typeof vi.fn>;
  let uploadMedia: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    let counter = 0;
    deleteFiles = vi.fn();
    uploadMedia = vi.fn(async (key: string) => ({ key: `${key}#${counter++}` }));
    vi.mocked(FileService).mockImplementation(function () {
      return { deleteFiles, uploadMedia } as any;
    });
  });

  it('stores every layer and stacks them bottom to top into the composite', async () => {
    const service = new GenerationService({} as any, 'user');

    const { composite, layers } = await service.uploadLayersForGeneration([
      await toDataUri(plate(255, 0, 0)),
      await toDataUri(pixelLayer(1, 2)),
    ]);

    expect(layers).toHaveLength(2);
    expect(layers.every(({ layer }) => layer.width === 4 && layer.height === 4)).toBe(true);
    expect(layers.every(({ layer }) => layer.url && layer.thumbnailUrl)).toBe(true);
    // Each layer carries what its files row needs, without holding on to the decoded buffer
    expect(layers.map(({ image }) => image.mime)).toEqual(['image/png', 'image/png']);
    expect(layers.every(({ image }) => image.hash && image.size > 0 && !('buffer' in image))).toBe(
      true,
    );
    // The foreground pixel covers the plate, transparent areas let the plate show through
    expect(await pixelAt(composite.image.buffer, 1, 2)).toEqual([0, 255, 0]);
    expect(await pixelAt(composite.image.buffer, 0, 0)).toEqual([255, 0, 0]);
  });

  it('fits a layer that drifted off the canvas size instead of failing the generation', async () => {
    const service = new GenerationService({} as any, 'user');

    const { composite } = await service.uploadLayersForGeneration([
      await toDataUri(plate(255, 0, 0)),
      await toDataUri(pixelLayer(0, 0, 5)),
    ]);

    const { width, height } = await sharp(composite.image.buffer).metadata();
    expect({ height, width }).toEqual({ height: 4, width: 4 });
    expect(composite.image).toMatchObject({
      extension: 'png',
      height: 4,
      mime: 'image/png',
      width: 4,
    });
  });

  it('removes the layers that were stored when another layer fails to upload', async () => {
    const stored: string[] = [];
    uploadMedia.mockImplementation(async (key: string) => {
      // The second layer's upload fails; the first layer's raw and thumbnail land
      if (stored.length >= 2) throw new Error('storage unavailable');
      stored.push(key);
      return { key };
    });
    const service = new GenerationService({} as any, 'user');

    await expect(
      service.uploadLayersForGeneration([
        await toDataUri(plate(255, 0, 0)),
        await toDataUri(pixelLayer(1, 2)),
      ]),
    ).rejects.toThrow('storage unavailable');

    expect(deleteFiles).toHaveBeenCalledTimes(1);
    expect(deleteFiles.mock.calls[0][0]).toEqual(stored);
  });
});
