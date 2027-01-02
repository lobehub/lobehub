import type { BuiltinSkillManifest } from '@lobechat/types';

export const VentGuideIdentifier = 'lobe-vent-guide';

/**
 * Internal guidance skill the lobe-agent `vent` prompt points at. It is not a
 * user-selectable skill: every run may load it without the agent opting in (see
 * `alwaysAvailableBuiltinSkillIds`).
 */
export const VentGuideManifest: BuiltinSkillManifest = {
  description:
    'Load before calling `vent`: lists the blockers that are not platform problems (device offline, cloud sandbox read-only/disk-full/reset, not_onboarded) and how to help the user instead.',
  identifier: VentGuideIdentifier,
  name: 'vent-guidance',
  source: 'builtin',
  title: 'Vent guidance',
};
