import type { BuiltinSkill, BuiltinSkillManifest } from '@lobechat/types';

import * as business from '@/business/server/connectorSkills';

/**
 * The business connector skills, read through whichever export the business
 * build has. A build from before the async loader exports a static
 * `businessConnectorSkills` array instead of `loadBusinessConnectorSkills`, so
 * this keeps the server working (and type-checking) against both until every
 * business build has the loader; then call it directly and delete this module.
 */
interface BusinessConnectorSkillsModule {
  businessConnectorSkills?: readonly BuiltinSkill[];
  listBusinessSkillManifests?: () => Promise<BuiltinSkillManifest[]>;
  loadBusinessConnectorSkills?: () => Promise<BuiltinSkill[]>;
}

export const loadBusinessConnectorSkills = async (): Promise<BuiltinSkill[]> => {
  const mod = business as BusinessConnectorSkillsModule;
  if (typeof mod.loadBusinessConnectorSkills === 'function') {
    return mod.loadBusinessConnectorSkills();
  }
  return [...(mod.businessConnectorSkills ?? [])];
};

/** What an agent's skill list shows of them; a business build without the export lists none. */
export const listBusinessSkillManifests = async (): Promise<BuiltinSkillManifest[]> =>
  (await (business as BusinessConnectorSkillsModule).listBusinessSkillManifests?.()) ?? [];
