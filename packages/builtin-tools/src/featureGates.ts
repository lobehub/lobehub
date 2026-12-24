import { ArtboardIdentifier } from '@lobechat/builtin-tool-artboard';
import { CanvasIdentifier } from '@lobechat/builtin-tool-canvas';
import { DashboardIdentifier, LegacyDashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import { WebhookIdentifier } from '@lobechat/builtin-tool-webhook';
import type { IFeatureFlagsState } from '@lobechat/types';

/** Builtin tools that exist only while a runtime feature flag is on for the user. */
export const FEATURE_GATED_TOOLS: Record<string, keyof IFeatureFlagsState> = {
  [ArtboardIdentifier]: 'enableArtboard',
  [DashboardIdentifier]: 'enableDashboard',
  // A legacy pinned or replayed id must stay behind the same flag.
  [LegacyDashboardIdentifier]: 'enableDashboard',
  // Managing inbound webhooks is offered only where they can run at all.
  [WebhookIdentifier]: 'enableWebhook',
};

/**
 * Builtin tools replaced by a flagged one: offered only while that flag is off, so a
 * user always has exactly one of the two.
 */
export const SUPERSEDED_TOOLS: Record<string, keyof IFeatureFlagsState> = {
  [CanvasIdentifier]: 'enableArtboard',
};

/**
 * Identifiers to drop from a run's tool pool for the user's resolved flags.
 * Fails closed: a flag that is unset or anything but `true` hides its tool, and
 * keeps the tool it would supersede.
 * Hosts add these to the run's disabled identifiers, which leave the pool
 * outright — explicit activation cannot bring them back.
 */
export const getFeatureDisabledToolIds = (flags: Partial<IFeatureFlagsState> | undefined) =>
  [...Object.keys(FEATURE_GATED_TOOLS), ...Object.keys(SUPERSEDED_TOOLS)].filter(
    (identifier) => !isToolEnabledByFeatureFlags(identifier, flags),
  );

/** Whether a builtin tool may be offered / listed for the user's resolved flags. */
export const isToolEnabledByFeatureFlags = (
  identifier: string,
  flags: Partial<IFeatureFlagsState> | undefined,
) => {
  const supersededBy = SUPERSEDED_TOOLS[identifier];
  if (supersededBy) return flags?.[supersededBy] !== true;
  const flag = FEATURE_GATED_TOOLS[identifier];
  return !flag || flags?.[flag] === true;
};
