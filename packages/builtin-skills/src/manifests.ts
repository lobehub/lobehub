import type { BuiltinSkillManifest } from '@lobechat/types';

import { AgentBrowserManifest } from './agent-browser/manifest';
import { ArtifactsManifest } from './artifacts/manifest';
import { LobeHubManifest } from './lobehub/manifest';

export { AgentBrowserIdentifier } from './agent-browser/manifest';
export { ArtifactsIdentifier } from './artifacts/manifest';
export { LobeHubIdentifier } from './lobehub/manifest';
// `skill-curation` is agent-scoped (Skill Curator only), so it has no public manifest here.
export { SkillCurationIdentifier } from './skill-curation/manifest';
// The vent guidance is always loadable (never user-selectable), so it has no public manifest here.
export { VentGuideIdentifier } from './vent-guide/manifest';

export const builtinSkillManifests: BuiltinSkillManifest[] = [
  AgentBrowserManifest,
  ArtifactsManifest,
  LobeHubManifest,
];
