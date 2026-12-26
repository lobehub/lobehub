import type { BuiltinManifestResolver } from '@lobechat/types';

import { WebBrowsingManifest } from './manifest';
import { buildSearchApiSpec } from './searchApiSpec';
import { WebBrowsingApiName } from './types';

export const resolveWebBrowsingManifest: BuiltinManifestResolver = (context) => {
  if (context.searchImageModes === undefined) return WebBrowsingManifest;

  return {
    ...WebBrowsingManifest,
    api: WebBrowsingManifest.api.map((api) =>
      api.name === WebBrowsingApiName.search
        ? { ...api, ...buildSearchApiSpec(context.searchImageModes) }
        : api,
    ),
  };
};
