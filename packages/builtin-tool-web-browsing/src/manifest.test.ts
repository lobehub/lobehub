import { expect, it } from 'vitest';

import { WebBrowsingManifest } from './manifest';
import { WebBrowsingApiName } from './types';

it('limits web search to 10 calls per operation across rephrased queries', () => {
  const search = WebBrowsingManifest.api.find((api) => api.name === WebBrowsingApiName.search);

  expect(search?.maxCallsPerOperation).toBe(10);
});
