import { SkillMaintainerExecutionRuntime } from '@lobechat/builtin-tool-skill-maintainer/executionRuntime';
import { describe, expect, it, vi } from 'vitest';

import { SkillManagementService } from '@/server/services/skillManagement';

import { skillManagementRuntime } from '../skillManagement';

vi.mock('@/server/services/skillManagement');

describe('skillManagementRuntime', () => {
  /**
   * @example
   * The hidden skill-management runtime declares the builtin identifier used by the registry.
   */
  it('declares the skill maintainer runtime identifier', () => {
    expect(skillManagementRuntime.identifier).toBe('builtin-skill-maintainer');
  });

  /**
   * @example
   * Server runtime construction requires persistence context.
   */
  it('throws if required server context is missing', () => {
    expect(() =>
      skillManagementRuntime.factory({ serverDB: {} as never, toolManifestMap: {} }),
    ).toThrow('userId and serverDB are required for Skill Management execution');
    expect(() => skillManagementRuntime.factory({ toolManifestMap: {}, userId: 'user-1' })).toThrow(
      'userId and serverDB are required for Skill Management execution',
    );
  });

  /**
   * @example
   * The registration factory creates a package-level runtime backed by SkillManagementService.
   */
  it('constructs a SkillMaintainerExecutionRuntime backed by a workspace-scoped document service', () => {
    const runtime = skillManagementRuntime.factory({
      serverDB: {} as never,
      toolManifestMap: {},
      userId: 'user-1',
      workspaceId: 'ws-1',
    });

    expect(runtime).toBeInstanceOf(SkillMaintainerExecutionRuntime);
    expect(SkillManagementService).toHaveBeenCalledWith({}, 'user-1', 'ws-1');
  });

  /**
   * @example
   * New skills go to the registry through SkillManagementService, stamped with a system origin.
   */
  it('creates skills through SkillManagementService with a system origin', async () => {
    const createSkill = vi.fn().mockResolvedValue({
      bundle: { agentDocumentId: 'skl_1', documentId: 'skl_1', filename: 'x', title: 'x' },
      description: 'd',
      frontmatter: { description: 'd', name: 'release-notes' },
      index: { agentDocumentId: 'skl_1', documentId: 'skl_1', filename: 'SKILL.md', title: 'x' },
      name: 'release-notes',
      title: 'release-notes',
    });
    vi.mocked(SkillManagementService).mockImplementationOnce(function () {
      return { createSkill } as unknown as SkillManagementService;
    });
    const runtime = skillManagementRuntime.factory({
      operationId: 'op-1',
      serverDB: {} as never,
      toolManifestMap: {},
      userId: 'user-1',
    });

    const result = await runtime.createSkill(
      { bodyMarkdown: 'Body', description: 'd', name: 'release-notes', title: 'Release notes' },
      { agentId: 'agent-1' },
    );

    expect(result.success).toBe(true);
    expect(createSkill).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-1',
        name: 'release-notes',
        origin: { agentId: 'agent-1', kind: 'system', operationId: 'op-1' },
      }),
    );
  });
});
