import { CredsIdentifier, UpcomingVaultsIdentifier } from '@lobechat/builtin-tool-creds';
import { DashboardIdentifier, LegacyDashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import { GoalIdentifier, LegacyGoalIdentifier } from '@lobechat/builtin-tool-goal';
import { LegacyMemoryIdentifier, MemoryIdentifier } from '@lobechat/builtin-tool-memory';
import { LegacySkillsIdentifier, SkillsIdentifier } from '@lobechat/builtin-tool-skills';
import { describe, expect, it } from 'vitest';

import { hasServerRuntime } from '../index';

describe('renamed builtin tools', () => {
  // Calls approved after a rename still name the tool by its old identifier.
  it.each([
    [GoalIdentifier, LegacyGoalIdentifier],
    [DashboardIdentifier, LegacyDashboardIdentifier],
    [CredsIdentifier, UpcomingVaultsIdentifier],
    [SkillsIdentifier, LegacySkillsIdentifier],
    [MemoryIdentifier, LegacyMemoryIdentifier],
    ['builtin-acceptance-evidence', 'lobe-acceptance-evidence'],
    ['builtin-attachments', 'lobe-attachments'],
    ['builtin-brief', 'lobe-brief'],
    ['builtin-calculator', 'lobe-calculator'],
    ['builtin-goal-report', 'lobe-goal-report'],
    ['builtin-goal-supervisor', 'lobe-goal-supervisor'],
    ['builtin-mcp-events', 'lobe-mcp-events'],
    ['builtin-self-feedback-intent', 'lobe-self-feedback-intent'],
    ['builtin-skill-maintainer', 'lobe-skill-maintainer'],
    ['builtin-verify', 'lobe-verify'],
    ['builtin-video-generation', 'lobe-video-generation'],
    ['builtin-webhook', 'lobe-webhook'],
    ['builtin-webhook-delivery', 'lobe-webhook-delivery'],
  ])('runs %s calls persisted as %s', (identifier, legacy) => {
    expect(hasServerRuntime(identifier)).toBe(true);
    expect(hasServerRuntime(legacy)).toBe(true);
  });
});
