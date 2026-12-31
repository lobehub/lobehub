import { describe, expect, it } from 'vitest';

import { buildWorkspaceAwarePath } from '../workspaceAwarePath';

describe('buildWorkspaceAwarePath', () => {
  it('returns the path unchanged when no active workspace slug exists', () => {
    expect(buildWorkspaceAwarePath('/memory', null)).toBe('/memory');
    expect(buildWorkspaceAwarePath('/memory', undefined)).toBe('/memory');
  });

  it('prefixes absolute paths with the active workspace slug', () => {
    expect(buildWorkspaceAwarePath('/memory', 'acme')).toBe('/acme/memory');
    expect(buildWorkspaceAwarePath('/agent/inbox', 'acme')).toBe('/acme/agent/inbox');
    expect(buildWorkspaceAwarePath('/image?model=image-model', 'acme')).toBe(
      '/acme/image?model=image-model',
    );
    expect(buildWorkspaceAwarePath('/video?model=video-model', 'acme')).toBe(
      '/acme/video?model=video-model',
    );
    expect(buildWorkspaceAwarePath('/marketplace/agent/jailbreak', 'acme')).toBe(
      '/acme/marketplace/agent/jailbreak',
    );
    expect(buildWorkspaceAwarePath('/group/group-1', 'acme')).toBe('/acme/group/group-1');
    expect(buildWorkspaceAwarePath('/project/project-1', 'acme')).toBe('/acme/project/project-1');
    expect(buildWorkspaceAwarePath('/projects', 'acme')).toBe('/acme/projects');
  });

  it('prefixes deep agent and evaluation paths used by cross-page navigation', () => {
    expect(buildWorkspaceAwarePath('/agent/agent-1/profile', 'acme')).toBe(
      '/acme/agent/agent-1/profile',
    );
    expect(buildWorkspaceAwarePath('/agent/agent-1/topic-1', 'acme')).toBe(
      '/acme/agent/agent-1/topic-1',
    );
    expect(buildWorkspaceAwarePath('/eval/bench/bench-1/runs/run-1/cases/case-1', 'acme')).toBe(
      '/acme/eval/bench/bench-1/runs/run-1/cases/case-1',
    );
  });

  // Regression: `/goal/:goalId` is mirrored under `/:workspaceSlug`, but the
  // prefix allowlist missed it — a copied workspace goal link (a goal with no
  // agent, e.g. a project goal) opened in the personal scope.
  it('keeps acceptance reports inside the active workspace', () => {
    expect(buildWorkspaceAwarePath('/acceptance', 'acme')).toBe('/acme/acceptance');
    expect(buildWorkspaceAwarePath('/acceptance/acc_1/check/chk_1', 'acme')).toBe(
      '/acme/acceptance/acc_1/check/chk_1',
    );
  });

  it('prefixes top-level goal paths', () => {
    expect(buildWorkspaceAwarePath('/goal/goal_1', 'acme')).toBe('/acme/goal/goal_1');
    expect(buildWorkspaceAwarePath('/goal', 'acme')).toBe('/acme/goal');
  });

  it('bypasses the prefix when `escape` is true', () => {
    expect(buildWorkspaceAwarePath('/settings/memory', 'acme', { escape: true })).toBe(
      '/settings/memory',
    );
    expect(buildWorkspaceAwarePath('/settings/plans', 'acme', { escape: true })).toBe(
      '/settings/plans',
    );
  });

  it('does not double-prefix when the path is already under the active slug', () => {
    expect(buildWorkspaceAwarePath('/acme', 'acme')).toBe('/acme');
    expect(buildWorkspaceAwarePath('/acme/memory', 'acme')).toBe('/acme/memory');
  });

  it('does not prefix paths already qualified by another workspace slug', () => {
    expect(buildWorkspaceAwarePath('/test-team/agent/agent-1', 'acme')).toBe(
      '/test-team/agent/agent-1',
    );
    expect(buildWorkspaceAwarePath('/test-team/settings/general', 'acme')).toBe(
      '/test-team/settings/general',
    );
  });

  it('leaves relative paths alone (router resolves them)', () => {
    expect(buildWorkspaceAwarePath('memory', 'acme')).toBe('memory');
    expect(buildWorkspaceAwarePath('../tasks', 'acme')).toBe('../tasks');
  });

  it('skips prefix for personal-only top-level paths', () => {
    expect(buildWorkspaceAwarePath('/apps', 'acme')).toBe('/apps');
    expect(buildWorkspaceAwarePath('/apps?source=menu', 'acme')).toBe('/apps?source=menu');
    expect(buildWorkspaceAwarePath('/apps/companion', 'acme')).toBe('/acme/apps/companion');
    expect(buildWorkspaceAwarePath('/onboarding/agent', 'acme')).toBe('/onboarding/agent');
    expect(buildWorkspaceAwarePath('/me/profile', 'acme')).toBe('/me/profile');
    expect(buildWorkspaceAwarePath('/share/t/foo', 'acme')).toBe('/share/t/foo');
    expect(buildWorkspaceAwarePath('/devtools', 'acme')).toBe('/devtools');
    // Workspace invite acceptance is a standalone root-level page (no
    // `/:workspaceSlug` mirror), so notifications linking to it must not be
    // prefixed while the recipient sits inside another workspace.
    expect(buildWorkspaceAwarePath('/invite/tok-123', 'acme')).toBe('/invite/tok-123');
  });

  it('prefixes settings sub-paths that have a workspace mirror', () => {
    expect(buildWorkspaceAwarePath('/settings/general', 'acme')).toBe('/acme/settings/general');
    expect(buildWorkspaceAwarePath('/settings/members', 'acme')).toBe('/acme/settings/members');
    expect(buildWorkspaceAwarePath('/settings/plans', 'acme')).toBe('/acme/settings/plans');
    expect(buildWorkspaceAwarePath('/settings/invoices', 'acme')).toBe('/acme/settings/invoices');
    expect(buildWorkspaceAwarePath('/settings/billing', 'acme')).toBe('/acme/settings/billing');
    expect(buildWorkspaceAwarePath('/settings/credits', 'acme')).toBe('/acme/settings/credits');
    expect(buildWorkspaceAwarePath('/settings/usage', 'acme')).toBe('/acme/settings/usage');
    expect(buildWorkspaceAwarePath('/settings/skill', 'acme')).toBe('/acme/settings/skill');
    expect(buildWorkspaceAwarePath('/settings/connector', 'acme')).toBe('/acme/settings/connector');
    // Their new Marketplace homes follow the active workspace the same way.
    expect(buildWorkspaceAwarePath('/marketplace/skill/installed', 'acme')).toBe(
      '/acme/marketplace/skill/installed',
    );
    expect(buildWorkspaceAwarePath('/marketplace/connector?open=mcp-connector%3Amwe', 'acme')).toBe(
      '/acme/marketplace/connector?open=mcp-connector%3Amwe',
    );
    expect(buildWorkspaceAwarePath('/settings/devices', 'acme')).toBe('/acme/settings/devices');
    expect(buildWorkspaceAwarePath('/settings/labels', 'acme')).toBe('/acme/settings/labels');
    expect(buildWorkspaceAwarePath('/settings/audit-log', 'acme')).toBe('/acme/settings/audit-log');
    expect(buildWorkspaceAwarePath('/settings/storage', 'acme')).toBe('/acme/settings/storage');
    expect(buildWorkspaceAwarePath('/settings/trash', 'acme')).toBe('/acme/settings/trash');
    expect(buildWorkspaceAwarePath('/settings/credential', 'acme')).toBe(
      '/acme/settings/credential',
    );
    // Legacy alias — prefixed, then the router redirects to `credential`.
    expect(buildWorkspaceAwarePath('/settings/creds', 'acme')).toBe('/acme/settings/creds');
    expect(buildWorkspaceAwarePath('/settings/statistics', 'acme')).toBe(
      '/acme/settings/statistics',
    );
    // Legacy alias — prefixed, then the router redirects to `statistics`.
    expect(buildWorkspaceAwarePath('/settings/stats', 'acme')).toBe('/acme/settings/stats');
    expect(buildWorkspaceAwarePath('/settings/oauth-apps', 'acme')).toBe(
      '/acme/settings/oauth-apps',
    );
    expect(buildWorkspaceAwarePath('/settings/oauth-apps/client-1', 'acme')).toBe(
      '/acme/settings/oauth-apps/client-1',
    );
    expect(buildWorkspaceAwarePath('/settings/provider/openai', 'acme')).toBe(
      '/acme/settings/provider/openai',
    );
  });

  // Account-level tabs are mirrored under the workspace so members can reach
  // them without leaving it.
  it('prefixes the account-level settings tabs', () => {
    expect(buildWorkspaceAwarePath('/settings/profile', 'acme')).toBe('/acme/settings/profile');
    expect(buildWorkspaceAwarePath('/settings/appearance', 'acme')).toBe(
      '/acme/settings/appearance',
    );
    expect(buildWorkspaceAwarePath('/settings/hotkey', 'acme')).toBe('/acme/settings/hotkey');
    expect(buildWorkspaceAwarePath('/settings/messenger', 'acme')).toBe('/acme/settings/messenger');
    expect(buildWorkspaceAwarePath('/settings/messenger/slack', 'acme')).toBe(
      '/acme/settings/messenger/slack',
    );
    expect(buildWorkspaceAwarePath('/settings/advanced', 'acme')).toBe('/acme/settings/advanced');
    expect(buildWorkspaceAwarePath('/settings/labs', 'acme')).toBe('/acme/settings/labs');
    expect(buildWorkspaceAwarePath('/settings/about', 'acme')).toBe('/acme/settings/about');
  });

  it('skips prefix for personal-only settings sub-paths', () => {
    expect(buildWorkspaceAwarePath('/settings/llm', 'acme')).toBe('/settings/llm');
    expect(buildWorkspaceAwarePath('/settings/memory', 'acme')).toBe('/settings/memory');
    expect(buildWorkspaceAwarePath('/settings/referral', 'acme')).toBe('/settings/referral');
    expect(buildWorkspaceAwarePath('/settings/system-tools', 'acme')).toBe(
      '/settings/system-tools',
    );
  });

  it('prefixes the `/settings` index — both personal and workspace have a meaningful redirect', () => {
    expect(buildWorkspaceAwarePath('/settings', 'acme')).toBe('/acme/settings');
    expect(buildWorkspaceAwarePath('/settings/', 'acme')).toBe('/acme/settings/');
    expect(buildWorkspaceAwarePath('/settings?foo=bar', 'acme')).toBe('/acme/settings?foo=bar');
  });
});
