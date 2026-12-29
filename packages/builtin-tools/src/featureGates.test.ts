import { ArtboardIdentifier } from '@lobechat/builtin-tool-artboard';
import { CanvasIdentifier } from '@lobechat/builtin-tool-canvas';
import { DashboardIdentifier, LegacyDashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import { WebhookIdentifier } from '@lobechat/builtin-tool-webhook';
import { describe, expect, it } from 'vitest';

import { getFeatureDisabledToolIds, isToolEnabledByFeatureFlags } from './featureGates';

describe('feature-gated builtin tools', () => {
  it('drops the dashboard tool unless the dashboard flag is on', () => {
    expect(getFeatureDisabledToolIds(undefined)).toContain(DashboardIdentifier);
    expect(getFeatureDisabledToolIds(undefined)).toContain(LegacyDashboardIdentifier);
    expect(getFeatureDisabledToolIds({ enableDashboard: false })).toContain(DashboardIdentifier);
    expect(getFeatureDisabledToolIds({ enableDashboard: true })).not.toContain(DashboardIdentifier);
    expect(getFeatureDisabledToolIds({ enableDashboard: true })).not.toContain(
      LegacyDashboardIdentifier,
    );
  });

  it('drops the artboard tool unless the artboard flag is on', () => {
    expect(getFeatureDisabledToolIds(undefined)).toContain(ArtboardIdentifier);
    expect(getFeatureDisabledToolIds({ enableArtboard: true })).not.toContain(ArtboardIdentifier);
  });

  it('offers exactly one of artboard and the Canvas it supersedes', () => {
    const offered = (flags?: { enableArtboard?: boolean }) => {
      const dropped = getFeatureDisabledToolIds(flags);
      return [ArtboardIdentifier, CanvasIdentifier].filter((id) => !dropped.includes(id));
    };

    expect(offered(undefined)).toEqual([CanvasIdentifier]);
    expect(offered({ enableArtboard: false })).toEqual([CanvasIdentifier]);
    expect(offered({ enableArtboard: true })).toEqual([ArtboardIdentifier]);
    expect(isToolEnabledByFeatureFlags(CanvasIdentifier, { enableArtboard: true })).toBe(false);
    expect(isToolEnabledByFeatureFlags(CanvasIdentifier, {})).toBe(true);
  });

  it('only gates tools that declare a flag', () => {
    expect(isToolEnabledByFeatureFlags(DashboardIdentifier, {})).toBe(false);
    expect(isToolEnabledByFeatureFlags(DashboardIdentifier, { enableDashboard: true })).toBe(true);
    expect(isToolEnabledByFeatureFlags('lobe-web-browsing', {})).toBe(true);
  });

  it('drops the webhook tool unless the webhook flag is on', () => {
    expect(getFeatureDisabledToolIds(undefined)).toContain(WebhookIdentifier);
    expect(getFeatureDisabledToolIds({ enableWebhook: false })).toContain(WebhookIdentifier);
    expect(getFeatureDisabledToolIds({ enableWebhook: true })).not.toContain(WebhookIdentifier);
    expect(isToolEnabledByFeatureFlags(WebhookIdentifier, { enableDashboard: true })).toBe(false);
    expect(isToolEnabledByFeatureFlags(WebhookIdentifier, { enableWebhook: true })).toBe(true);
  });
});
