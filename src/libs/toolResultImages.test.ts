import { describe, expect, it } from 'vitest';

import { imagesOf, withoutRenderedImageLinks } from './toolResultImages';

describe('toolResultImages', () => {
  it('keeps only image entries with a displayable URL', () => {
    expect(
      imagesOf({
        images: [
          { mediaType: 'image/png', url: 'https://files.example/a.png' },
          { mediaType: 'image/png' },
          null,
          'https://files.example/not-an-object.png',
        ],
      }),
    ).toEqual([{ mediaType: 'image/png', url: 'https://files.example/a.png' }]);
  });

  it('removes only the markdown copy of an image the card renders', () => {
    const rendered = 'https://files.example/rendered.png';
    const linkedOnly = 'https://files.example/linked-only.png';

    expect(
      withoutRenderedImageLinks(`Captured screen\n\n![](${rendered})\n\n![](${linkedOnly})`, [
        { url: rendered },
      ]),
    ).toBe(`Captured screen\n\n![](${linkedOnly})`);
  });
});
