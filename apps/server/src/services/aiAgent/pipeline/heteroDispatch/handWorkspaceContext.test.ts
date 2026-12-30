import type { WorkingDirEntry, WorkspaceInitResult } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WORKSPACE_INIT_TTL_MS } from '../../workspaceInitCache';

const mocks = vi.hoisted(() => ({
  afterUnscoped: vi.fn((fn: () => Promise<void> | void) => {
    void fn();
  }),
  claimWorkspaceRescan: vi.fn(),
  initWorkspace: vi.fn(),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    initWorkspace: mocks.initWorkspace,
  },
}));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    workspaceRescan: {
      claim: mocks.claimWorkspaceRescan,
    },
  },
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: mocks.afterUnscoped,
}));

const {
  formatHandWorkspaceContext,
  formatSelectedHandSkillsContext,
  HAND_WORKSPACE_INIT_TIMEOUT_MS,
  resolveHandWorkspaceInit,
} = await import('./handWorkspaceContext');

const sampleWorkspace: WorkspaceInitResult = {
  instructions: [
    { content: 'Root rules.', path: '/Users/dev/repo/AGENTS.md', source: 'AGENTS.md' },
    {
      content: 'Package rules.',
      path: '/Users/dev/repo/apps/web/CLAUDE.md',
      source: 'CLAUDE.md',
    },
  ],
  skills: [
    {
      description: 'Deploy the app',
      name: 'deploy',
      path: '/Users/dev/repo/.agents/skills/deploy/SKILL.md',
      scope: 'project',
    },
    {
      description: 'Review PRs carefully',
      name: 'code-review',
      path: '/Users/dev/.claude/skills/code-review/SKILL.md',
      scope: 'device',
    },
  ],
};

const createDeviceModel = (initial: WorkingDirEntry[] = []) => {
  let dirs = initial;
  const mutate = vi.fn(
    async (_deviceId: string, fn: (current: WorkingDirEntry[]) => WorkingDirEntry[]) => {
      dirs = fn(dirs);
      return dirs;
    },
  );
  return {
    getDirs: () => dirs,
    model: {
      mutatePersonalDeviceWorkingDirs: mutate,
      mutateWorkspaceDeviceWorkingDirs: mutate,
    },
    mutate,
  };
};

describe('resolveHandWorkspaceInit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.claimWorkspaceRescan.mockResolvedValue(true);
  });

  it('reuses a fresh cached workspace without calling initWorkspace', async () => {
    const { model } = createDeviceModel();
    const cachedDir: WorkingDirEntry = {
      path: '/Users/dev/repo',
      workspace: sampleWorkspace,
      workspaceScannedAt: Date.now() - 10_000,
    };

    const result = await resolveHandWorkspaceInit({
      cacheKeyPath: '/Users/dev/repo',
      device: { deviceId: 'dev_hand', workingDirs: [cachedDir] },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: '/Users/dev/repo',
      isWaking: false,
      userId: 'u_1',
    });

    expect(result).toEqual(sampleWorkspace);
    expect(mocks.initWorkspace).not.toHaveBeenCalled();
  });

  it('scans inline on a cold miss and persists the scan into personal workingDirs', async () => {
    const { getDirs, model } = createDeviceModel([{ path: '/Users/dev/repo', repoType: 'github' }]);
    mocks.initWorkspace.mockResolvedValue(sampleWorkspace);

    const result = await resolveHandWorkspaceInit({
      cacheKeyPath: '/Users/dev/repo',
      device: {
        deviceId: 'dev_hand',
        workingDirs: [{ path: '/Users/dev/repo', repoType: 'github' }],
      },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: '/Users/dev/repo',
      isWaking: false,
      userId: 'u_1',
    });

    expect(result).toEqual(sampleWorkspace);
    expect(mocks.initWorkspace).toHaveBeenCalledWith({
      deviceId: 'dev_hand',
      scope: '/Users/dev/repo',
      timeout: HAND_WORKSPACE_INIT_TIMEOUT_MS,
      userId: 'u_1',
      workspaceId: undefined,
    });
    expect(getDirs()[0]).toMatchObject({
      path: '/Users/dev/repo',
      repoType: 'github',
      workspace: sampleWorkspace,
    });
    expect(getDirs()[0].workspaceScannedAt).toBeTypeOf('number');
  });

  it('keys worktree scans on the source cacheKeyPath and scans the effective worktree path', async () => {
    const { getDirs, model } = createDeviceModel([{ path: '/Users/dev/repo' }]);
    mocks.initWorkspace.mockResolvedValue(sampleWorkspace);

    await resolveHandWorkspaceInit({
      cacheKeyPath: '/Users/dev/repo',
      device: { deviceId: 'dev_hand', workingDirs: [{ path: '/Users/dev/repo' }] },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: '/Users/dev/.lobehub/worktrees/wt-1',
      isWaking: false,
      userId: 'u_1',
    });

    expect(mocks.initWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ scope: '/Users/dev/.lobehub/worktrees/wt-1' }),
    );
    expect(getDirs()).toHaveLength(1);
    expect(getDirs()[0].path).toBe('/Users/dev/repo');
    expect(getDirs()[0].workspace).toEqual(sampleWorkspace);
  });

  it('serves a stale cached workspace immediately and refreshes in the background', async () => {
    const staleEntry: WorkingDirEntry = {
      path: '/Users/dev/repo',
      workspace: sampleWorkspace,
      workspaceScannedAt: Date.now() - WORKSPACE_INIT_TTL_MS - 5000,
    };
    const refreshed: WorkspaceInitResult = {
      instructions: [],
      skills: [
        {
          description: 'Fresh skill',
          name: 'fresh',
          path: '/Users/dev/.claude/skills/fresh/SKILL.md',
          scope: 'device',
        },
      ],
    };
    const { getDirs, model } = createDeviceModel([staleEntry]);
    mocks.initWorkspace.mockResolvedValue(refreshed);

    const result = await resolveHandWorkspaceInit({
      cacheKeyPath: '/Users/dev/repo',
      device: { deviceId: 'dev_hand', workingDirs: [staleEntry] },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: '/Users/dev/repo',
      isWaking: false,
      userId: 'u_1',
    });

    expect(result).toEqual(sampleWorkspace);
    expect(mocks.afterUnscoped).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(getDirs()[0].workspace).toEqual(refreshed);
    });
  });

  it('scans home device skills when no working directory is bound without writing to workingDirs', async () => {
    const { model, mutate } = createDeviceModel();
    const deviceOnly: WorkspaceInitResult = {
      instructions: [],
      skills: [sampleWorkspace.skills[1]],
    };
    mocks.initWorkspace.mockResolvedValue(deviceOnly);

    const result = await resolveHandWorkspaceInit({
      device: { deviceId: 'dev_hand', workingDirs: [] },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: undefined,
      isWaking: false,
      userId: 'u_1',
    });

    expect(result).toEqual(deviceOnly);
    expect(mocks.initWorkspace).toHaveBeenCalledWith({
      deviceId: 'dev_hand',
      timeout: HAND_WORKSPACE_INIT_TIMEOUT_MS,
      userId: 'u_1',
      workspaceId: undefined,
    });
    expect(mutate).not.toHaveBeenCalled();
  });

  it('never calls initWorkspace when the Hand is waking or on a resumed turn without missing selected skills', async () => {
    const { model } = createDeviceModel();
    const staleEntry: WorkingDirEntry = {
      path: '/Users/dev/repo',
      workspace: sampleWorkspace,
      workspaceScannedAt: 0,
    };

    const waking = await resolveHandWorkspaceInit({
      device: { deviceId: 'dev_hand', workingDirs: [staleEntry] },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: '/Users/dev/repo',
      isWaking: true,
      userId: 'u_1',
    });
    expect(waking).toEqual(sampleWorkspace);

    const resumed = await resolveHandWorkspaceInit({
      device: { deviceId: 'dev_hand', workingDirs: [staleEntry] },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: '/Users/dev/repo',
      isWaking: false,
      resumeSessionId: 'sess_1',
      userId: 'u_1',
    });
    expect(resumed).toEqual(sampleWorkspace);
    expect(mocks.initWorkspace).not.toHaveBeenCalled();
  });

  it('rescans inline on a resumed turn when an explicitly selected filesystem skill is missing from cache', async () => {
    const cachedEntry: WorkingDirEntry = {
      path: '/Users/dev/repo',
      workspace: sampleWorkspace,
      workspaceScannedAt: Date.now() - 1000,
    };
    const updated: WorkspaceInitResult = {
      ...sampleWorkspace,
      skills: [
        ...sampleWorkspace.skills,
        {
          description: 'Newly installed',
          name: 'new-skill',
          path: '/Users/dev/.claude/skills/new-skill/SKILL.md',
          scope: 'device',
        },
      ],
    };
    const { model } = createDeviceModel([cachedEntry]);
    mocks.initWorkspace.mockResolvedValue(updated);

    const result = await resolveHandWorkspaceInit({
      device: { deviceId: 'dev_hand', workingDirs: [cachedEntry] },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: '/Users/dev/repo',
      isWaking: false,
      resumeSessionId: 'sess_1',
      selectedSkillIds: ['projectSkill:new-skill'],
      userId: 'u_1',
    });

    expect(mocks.initWorkspace).toHaveBeenCalledTimes(1);
    expect(result).toEqual(updated);
  });

  it('degrades gracefully when initWorkspace throws', async () => {
    const { model } = createDeviceModel();
    mocks.initWorkspace.mockRejectedValue(new Error('gateway timeout'));

    const result = await resolveHandWorkspaceInit({
      device: { deviceId: 'dev_hand', workingDirs: [] },
      deviceId: 'dev_hand',
      deviceModel: model,
      effectiveCwd: '/Users/dev/repo',
      isWaking: false,
      userId: 'u_1',
    });

    expect(result).toBeUndefined();
  });
});

describe('formatHandWorkspaceContext', () => {
  it('returns undefined when neither instructions nor usable skills exist', () => {
    expect(formatHandWorkspaceContext(undefined, { mode: 'device-exec' })).toBeUndefined();
    expect(
      formatHandWorkspaceContext(
        {
          instructions: [],
          skills: [
            {
              description: 'Hidden skill',
              disableModelInvocation: true,
              name: 'manual-only',
              path: '/Users/dev/.claude/skills/manual-only/SKILL.md',
              scope: 'device',
            },
            {
              description: '   ',
              name: 'no-desc',
              path: '/Users/dev/.claude/skills/no-desc/SKILL.md',
              scope: 'project',
            },
          ],
        },
        { mode: 'device-exec' },
      ),
    ).toBeUndefined();
  });

  it('renders instructions and both project & device skills with lh device guidance in device-exec mode', () => {
    const rendered = formatHandWorkspaceContext(sampleWorkspace, {
      deviceName: 'MacBook Pro',
      mode: 'device-exec',
    })!;

    expect(rendered).toContain('<hand_device_workspace device="MacBook Pro">');
    expect(rendered).toContain(
      '<project_instructions source="AGENTS.md" path="/Users/dev/repo/AGENTS.md">\nRoot rules.\n</project_instructions>',
    );
    expect(rendered).toContain(
      '<project_instructions source="CLAUDE.md" path="/Users/dev/repo/apps/web/CLAUDE.md">\nPackage rules.\n</project_instructions>',
    );
    expect(rendered).toContain('lh device read <path>');
    expect(rendered).toContain('lh device exec -- ...');
    expect(rendered).toContain(
      '<skill name="deploy" source="project" path="/Users/dev/repo/.agents/skills/deploy/SKILL.md">Deploy the app</skill>',
    );
    expect(rendered).toContain(
      '<skill name="code-review" source="device" path="/Users/dev/.claude/skills/code-review/SKILL.md">Review PRs carefully</skill>',
    );
  });

  it('uses read_file and run_command guidance in hand-proxy mode', () => {
    const rendered = formatHandWorkspaceContext(
      { instructions: [], skills: [sampleWorkspace.skills[1]] },
      { mode: 'hand-proxy' },
    )!;

    expect(rendered).toContain('`read_file`');
    expect(rendered).toContain('`run_command`');
    expect(rendered).not.toContain('lh device read');
    expect(rendered).not.toContain('<project_instructions');
  });

  it('keeps an explicitly selected skill even when disableModelInvocation is true', () => {
    const rendered = formatHandWorkspaceContext(
      {
        instructions: [],
        skills: [
          {
            description: 'Manual deploy flow',
            disableModelInvocation: true,
            name: 'manual-deploy',
            path: '/Users/dev/.claude/skills/manual-deploy/SKILL.md',
            scope: 'device',
          },
        ],
      },
      { mode: 'device-exec', selectedSkillIds: ['projectSkill:manual-deploy'] },
    )!;

    expect(rendered).toContain('name="manual-deploy"');
  });

  it('spends the instruction budget nearest-first and truncates older parent files', () => {
    const rendered = formatHandWorkspaceContext(
      {
        instructions: [
          { content: 'A'.repeat(100), path: '/repo/AGENTS.md', source: 'AGENTS.md' },
          { content: 'B'.repeat(40), path: '/repo/pkg/CLAUDE.md', source: 'CLAUDE.md' },
        ],
        skills: [],
      },
      { maxInstructionChars: 60, mode: 'device-exec' },
    )!;

    expect(rendered).toContain('B'.repeat(40));
    expect(rendered).toContain('A'.repeat(20));
    expect(rendered).toContain('[Truncated. Read /repo/AGENTS.md');
  });

  it('compacts long skill lists while preserving every skill path and reports omissions when over budget', () => {
    const manySkills = Array.from({ length: 40 }, (_, i) => ({
      description: `Detailed instructions for skill number ${i}: ${'x'.repeat(200)}`,
      name: `skill-${i}`,
      path: `/Users/dev/.claude/skills/skill-${i}/SKILL.md`,
      scope: 'device' as const,
    }));

    const compacted = formatHandWorkspaceContext(
      { instructions: [], skills: manySkills },
      { maxSkillsChars: 8000, mode: 'device-exec' },
    )!;

    expect(compacted).toContain('descriptions below are shortened');
    expect(compacted).toContain('path="/Users/dev/.claude/skills/skill-0/SKILL.md"');
    expect(compacted).toContain('path="/Users/dev/.claude/skills/skill-39/SKILL.md"');
    expect(compacted).not.toContain('more skills are not listed');

    const truncated = formatHandWorkspaceContext(
      { instructions: [], skills: manySkills },
      { maxSkillsChars: 3000, mode: 'device-exec' },
    )!;

    expect(truncated).toContain('more skills are not listed');
    expect(truncated).toContain('path="/Users/dev/.claude/skills/skill-0/SKILL.md"');
  });

  it('escapes XML special characters in attributes and skill descriptions', () => {
    const rendered = formatHandWorkspaceContext(
      {
        instructions: [],
        skills: [
          {
            description: 'Use <foo> & "bar"',
            name: 'a&b',
            path: '/Users/dev/"quoted"/SKILL.md',
            scope: 'device',
          },
        ],
      },
      { deviceName: 'Dev <Mac>', mode: 'device-exec' },
    )!;

    expect(rendered).toContain('<hand_device_workspace device="Dev &lt;Mac&gt;">');
    expect(rendered).toContain(
      'name="a&amp;b" source="device" path="/Users/dev/&quot;quoted&quot;/SKILL.md"',
    );
    expect(rendered).toContain('Use &lt;foo&gt; &amp; "bar"</skill>');
  });
});

describe('formatSelectedHandSkillsContext', () => {
  it('renders a compact reminder for explicitly selected skills on resumed turns', () => {
    const rendered = formatSelectedHandSkillsContext(sampleWorkspace, {
      mode: 'device-exec',
      selectedSkillIds: ['projectSkill:code-review'],
    })!;

    expect(rendered).toContain('<selected_hand_skills>');
    expect(rendered).toContain('lh device read <path>');
    expect(rendered).toContain('path="/Users/dev/.claude/skills/code-review/SKILL.md"');
    expect(rendered).not.toContain('deploy');
  });

  it('returns undefined when no selected skill matches', () => {
    expect(
      formatSelectedHandSkillsContext(sampleWorkspace, {
        mode: 'device-exec',
        selectedSkillIds: ['db-skill'],
      }),
    ).toBeUndefined();
  });
});
