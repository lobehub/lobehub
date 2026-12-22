import { describe, expect, it } from 'vitest';

import { createChatImageItem } from './attachments';

describe('createChatImageItem', () => {
  const base = { fileType: 'image/png', id: 'file-1', name: 'a.png', url: 'https://cdn/a.png' };

  it('maps the ThumbHash recorded at upload', () => {
    expect(
      createChatImageItem({
        ...base,
        metadata: { height: 10, ratio: 2, thumbhash: 'abc', width: 20 },
      }),
    ).toEqual({
      alt: 'a.png',
      height: 10,
      id: 'file-1',
      mimeType: 'image/png',
      ratio: 2,
      thumbhash: 'abc',
      url: 'https://cdn/a.png',
      width: 20,
    });
  });

  it.each([[undefined], [''], [42], [{ hash: 'abc' }]])(
    'leaves out a missing or malformed ThumbHash (%j)',
    (thumbhash) => {
      expect(createChatImageItem({ ...base, metadata: { thumbhash } })).not.toHaveProperty(
        'thumbhash',
      );
    },
  );
});
