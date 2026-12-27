import type { FilesStoreState } from '../../initialState';
import { type ResourceCreatorsParams, resourceCreatorsResource } from './projection';

/** Creators of one listing; `undefined` until hydrated or fetched. */
const creators = (params: ResourceCreatorsParams) => (s: FilesStoreState) =>
  s.resourceCreatorsMap[resourceCreatorsResource.key(params)];

export const resourceCreatorSelectors = { creators };
