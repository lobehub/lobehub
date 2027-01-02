import type { BuiltinInspector } from '@lobechat/types';

import { MemoryApiName } from '../../types';
import { AddActivityMemoryInspector } from './AddActivityMemory';
import { AddContextMemoryInspector } from './AddContextMemory';
import { AddIdentityMemoryInspector } from './AddIdentityMemory';
import { AddPreferenceMemoryInspector } from './AddPreferenceMemory';
import {
  RemoveActivityMemoryInspector,
  RemoveContextMemoryInspector,
  RemovePreferenceMemoryInspector,
  UpdateActivityMemoryInspector,
  UpdateContextMemoryInspector,
  UpdatePreferenceMemoryInspector,
} from './LayerMemoryWrite';
import { ListUserMemoriesInspector } from './ListUserMemories';
import { QueryTaxonomyOptionsInspector } from './QueryTaxonomyOptions';
import { RemoveIdentityMemoryInspector } from './RemoveIdentityMemory';
import { SearchUserMemoryInspector } from './SearchUserMemory';
import { UpdateIdentityMemoryInspector } from './UpdateIdentityMemory';

/**
 * Memory Inspector Components Registry
 *
 * Inspector components customize the title/header area
 * of tool calls in the conversation UI.
 */
export const MemoryInspectors: Record<string, BuiltinInspector> = {
  [MemoryApiName.addActivityMemory]: AddActivityMemoryInspector as BuiltinInspector,
  [MemoryApiName.addContextMemory]: AddContextMemoryInspector as BuiltinInspector,
  [MemoryApiName.addIdentityMemory]: AddIdentityMemoryInspector as BuiltinInspector,
  [MemoryApiName.addPreferenceMemory]: AddPreferenceMemoryInspector as BuiltinInspector,
  [MemoryApiName.listUserMemories]: ListUserMemoriesInspector as BuiltinInspector,
  [MemoryApiName.queryTaxonomyOptions]: QueryTaxonomyOptionsInspector as BuiltinInspector,
  [MemoryApiName.removeActivityMemory]: RemoveActivityMemoryInspector as BuiltinInspector,
  [MemoryApiName.removeContextMemory]: RemoveContextMemoryInspector as BuiltinInspector,
  [MemoryApiName.removeIdentityMemory]: RemoveIdentityMemoryInspector as BuiltinInspector,
  [MemoryApiName.removePreferenceMemory]: RemovePreferenceMemoryInspector as BuiltinInspector,
  [MemoryApiName.searchUserMemory]: SearchUserMemoryInspector as BuiltinInspector,
  [MemoryApiName.updateActivityMemory]: UpdateActivityMemoryInspector as BuiltinInspector,
  [MemoryApiName.updateContextMemory]: UpdateContextMemoryInspector as BuiltinInspector,
  [MemoryApiName.updateIdentityMemory]: UpdateIdentityMemoryInspector as BuiltinInspector,
  [MemoryApiName.updatePreferenceMemory]: UpdatePreferenceMemoryInspector as BuiltinInspector,
};

// Re-export individual inspectors
export { AddActivityMemoryInspector } from './AddActivityMemory';
export { AddContextMemoryInspector } from './AddContextMemory';
export { AddIdentityMemoryInspector } from './AddIdentityMemory';
export { AddPreferenceMemoryInspector } from './AddPreferenceMemory';
export {
  RemoveActivityMemoryInspector,
  RemoveContextMemoryInspector,
  RemovePreferenceMemoryInspector,
  UpdateActivityMemoryInspector,
  UpdateContextMemoryInspector,
  UpdatePreferenceMemoryInspector,
} from './LayerMemoryWrite';
export { ListUserMemoriesInspector } from './ListUserMemories';
export { QueryTaxonomyOptionsInspector } from './QueryTaxonomyOptions';
export { RemoveIdentityMemoryInspector } from './RemoveIdentityMemory';
export { SearchUserMemoryInspector } from './SearchUserMemory';
export { UpdateIdentityMemoryInspector } from './UpdateIdentityMemory';
