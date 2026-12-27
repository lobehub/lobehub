import { expect, it } from 'vitest';

import { WebBrowsingManifest } from './manifest';
import { WebBrowsingApiName } from './types';

it('limits web search to 10 calls per operation across rephrased queries', () => {
  const search = WebBrowsingManifest.api.find((api) => api.name === WebBrowsingApiName.search);

  expect(search?.maxCallsPerOperation).toBe(10);
  expect(search?.parameters.additionalProperties).toBe(false);
});

it('exposes 1-based offset paging on crawlSinglePage and forbids extra parameters', () => {
  const crawlSingle = WebBrowsingManifest.api.find(
    (api) => api.name === WebBrowsingApiName.crawlSinglePage,
  );

  expect(crawlSingle?.parameters.additionalProperties).toBe(false);
  expect(crawlSingle?.parameters.properties?.offset).toMatchObject({
    minimum: 1,
    type: 'integer',
  });
});

it('registers fetchSingleImage and fetchMultiImage without auto-expansion', () => {
  const single = WebBrowsingManifest.api.find(
    (api) => api.name === WebBrowsingApiName.fetchSingleImage,
  );
  const multi = WebBrowsingManifest.api.find(
    (api) => api.name === WebBrowsingApiName.fetchMultiImage,
  );

  expect(single).toMatchObject({
    parameters: {
      additionalProperties: false,
      properties: {
        url: { type: 'string' },
      },
      required: ['url'],
      type: 'object',
    },
  });
  expect(single).not.toHaveProperty('alwaysExpand');
  expect(single).not.toHaveProperty('expand');

  expect(multi).toMatchObject({
    parameters: {
      additionalProperties: false,
      properties: {
        urls: {
          items: { type: 'string' },
          maxItems: 12,
          minItems: 1,
          type: 'array',
        },
      },
      required: ['urls'],
      type: 'object',
    },
  });
  expect(multi).not.toHaveProperty('alwaysExpand');
  expect(multi).not.toHaveProperty('expand');
});

it('guides models to present and inspect image candidates', () => {
  expect(WebBrowsingManifest.systemRole).toContain(
    'present them visually with an available image-presentation option',
  );
  expect(WebBrowsingManifest.systemRole).toContain(
    'prefer an inline a2ui ImageGrid with url set to imgSrc and href set to url when <inline_visuals> is in context, or another suitable visual tool',
  );
  expect(WebBrowsingManifest.systemRole).not.toContain('renderUI');
  expect(WebBrowsingManifest.systemRole).toContain('fetchSingleImage');
  expect(WebBrowsingManifest.systemRole).toContain('fetchMultiImage');
  expect(WebBrowsingManifest.systemRole).toContain('temporary cached links');
  expect(WebBrowsingManifest.systemRole).toContain('origin hosts');
  expect(WebBrowsingManifest.systemRole).toContain('search again if an image fails to load');
  expect(WebBrowsingManifest.systemRole).toContain(
    'Do not pass an image direct link to `crawlSinglePage` or `crawlMultiPages`',
  );
  expect(WebBrowsingManifest.systemRole).not.toContain('Avoid proactive image reading');
});
