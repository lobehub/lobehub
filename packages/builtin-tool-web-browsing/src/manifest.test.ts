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
