// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildCoordinatorHandoffContext,
  buildHeteroProjectContext,
  buildRunProjectContextPrompt,
} from './projectContext';

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  listAgents: vi.fn(),
  listCoordinatedBy: vi.fn(),
  listKnowledgeBases: vi.fn(),
  listTasks: vi.fn(),
  resolveCoordinatorAgents: vi.fn(async (items: unknown[]) => items),
}));

vi.mock('@/database/models/project', () => ({
  ProjectModel: vi.fn().mockImplementation(function () {
    return mocks;
  }),
}));

const runnersContext = vi.hoisted(() => ({ read: vi.fn() }));

vi.mock('./projectRunners', () => ({ readProjectRunnersContext: runnersContext.read }));

const deps = { db: {} as never, userId: 'user-1' };

describe('buildRunProjectContextPrompt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runnersContext.read.mockResolvedValue({});
    mocks.findById.mockResolvedValue({
      coordinatorAgentId: 'agt-coord',
      description: 'Autumn launch',
      identifier: 'APO',
      name: 'Apollo Renamed',
      status: 'active',
    });
    mocks.listAgents.mockResolvedValue([
      { agent: { id: 'agt-coord', title: 'Coordinator' }, binding: { enabled: true } },
      {
        agent: { id: 'agt-writer', name: 'Justin', title: 'Writer' },
        binding: { enabled: true, role: 'copy' },
      },
      { agent: { id: 'agt-off', title: 'Paused' }, binding: { enabled: false, role: 'qa' } },
    ]);
    mocks.listKnowledgeBases.mockResolvedValue([
      { binding: { enabled: true }, knowledgeBase: { id: 'kb-1', name: 'Style guide' } },
      { binding: { enabled: false }, knowledgeBase: { id: 'kb-2', name: 'Old notes' } },
    ]);
    mocks.listTasks.mockResolvedValue([
      { identifier: 'APO-1', name: 'Done', status: 'completed' },
      { assigneeAgentId: 'agt-writer', identifier: 'APO-2', name: 'Draft', status: 'running' },
      { identifier: 'APO-3', name: 'Dropped', status: 'canceled' },
    ]);
  });

  it('reads the live project so renames and membership changes reach the next turn', async () => {
    const prompt = await buildRunProjectContextPrompt(deps, 'proj-1', 'agt-coord');

    expect(prompt).toContain('Apollo Renamed');
    expect(prompt).toContain('Justin (Writer) (agt-writer): copy');
    expect(prompt).not.toContain('agt-off');
    expect(prompt).toContain('Style guide (kb-1)');
    expect(prompt).not.toContain('Old notes');
    expect(prompt).toContain('<open_tasks total="1">');
    expect(prompt).toContain('APO-2');
    expect(prompt).not.toContain('APO-1');
    expect(prompt).toContain('<coordination_rules>');
  });

  it('treats LobeAI as the coordinator of a project whose main agent was cleared', async () => {
    mocks.findById.mockResolvedValue({
      coordinatorAgentId: null,
      identifier: 'APO',
      name: 'Apollo',
      status: 'active',
    });
    mocks.resolveCoordinatorAgents.mockImplementationOnce(async (items: any[]) =>
      items.map((item) => ({ ...item, coordinatorAgentId: 'agt-inbox' })),
    );

    const prompt = await buildRunProjectContextPrompt(deps, 'proj-1', 'agt-inbox');

    expect(prompt).toContain('<coordination_rules>');
  });

  it('adds nothing outside a project or when the project is gone', async () => {
    await expect(buildRunProjectContextPrompt(deps, undefined, 'agt-coord')).resolves.toBe(
      undefined,
    );
    mocks.findById.mockResolvedValue(null);
    await expect(buildRunProjectContextPrompt(deps, 'proj-1', 'agt-coord')).resolves.toBe(
      undefined,
    );
  });

  it('degrades to no project block when a read fails', async () => {
    mocks.listTasks.mockRejectedValue(new Error('connection reset'));

    await expect(buildRunProjectContextPrompt(deps, 'proj-1', 'agt-coord')).resolves.toBe(
      undefined,
    );
  });

  it('gives a CLI agent the wrapped context without tool-specific delegation rules', async () => {
    const context = await buildHeteroProjectContext(deps, 'proj-1', 'agt-coord');

    expect(context?.startsWith('<project_context>\n')).toBe(true);
    expect(context?.endsWith('\n</project_context>')).toBe(true);
    expect(context).toContain('Justin (Writer) (agt-writer): copy');
    expect(context).not.toContain('<coordination_rules>');
    // A CLI agent learns of the project's artboard only here.
    expect(context).toContain('<artboard_rules>');
    expect(context).toContain('lh artboard create');
    expect(context?.indexOf('</open_tasks>')).toBeLessThan(context!.indexOf('<artboard_rules>'));
    await expect(buildHeteroProjectContext(deps, undefined, 'agt-coord')).resolves.toBe(undefined);
  });
});

describe('buildRunProjectContextPrompt runners', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findById.mockResolvedValue({
      coordinatorAgentId: 'agt-coord',
      name: 'Apollo',
      status: 'active',
    });
    mocks.listAgents.mockResolvedValue([]);
    mocks.listKnowledgeBases.mockResolvedValue([]);
    mocks.listTasks.mockResolvedValue([]);
  });

  it('tells the agent where the work can run and what each runner prepares', async () => {
    runnersContext.read.mockResolvedValue({
      environment: { repositories: [{ url: 'https://github.com/lobehub/lobe-pet' }] },
      runners: [{ kind: 'sandbox' }],
    });

    const prompt = await buildRunProjectContextPrompt(deps, 'proj-1', 'agt-coord');

    expect(prompt).toContain('<runners');
    expect(prompt).toContain('1. Cloud sandbox');
    expect(prompt).toContain('https://github.com/lobehub/lobe-pet');
  });

  it('keeps the rest of the context when the runners cannot be read', async () => {
    runnersContext.read.mockRejectedValue(new Error('gateway down'));

    const prompt = await buildRunProjectContextPrompt(deps, 'proj-1', 'agt-coord');

    expect(prompt).toContain('Apollo');
    expect(prompt).not.toContain('<runners');
  });
});

// A coordinator asked in a Channel bound to no project got no project context, so "have Cook
// do X" went to a private conversation instead of the project's group Channel.
describe('buildCoordinatorHandoffContext', () => {
  beforeEach(() => vi.clearAllMocks());

  it('gives the hand-off rules for the one project the agent coordinates', async () => {
    mocks.listCoordinatedBy.mockResolvedValue([{ id: 'prj_1', name: 'Lobot' }]);

    const prompt = await buildCoordinatorHandoffContext(deps, 'agt-coord');

    expect(mocks.listCoordinatedBy).toHaveBeenCalledWith('agt-coord', 2);
    expect(prompt).toContain('<project id="prj_1"');
    expect(prompt).toContain("relay it in the project's group Channel");
    // Not in the project: no members, tasks or task-ownership claims.
    expect(prompt).not.toContain('<open_tasks');
    expect(prompt).not.toContain('belong to this project automatically');
    expect(mocks.findById).not.toHaveBeenCalled();
  });

  it('stays out when the agent coordinates none or several projects', async () => {
    mocks.listCoordinatedBy.mockResolvedValue([]);
    expect(await buildCoordinatorHandoffContext(deps, 'agt-x')).toBeUndefined();

    mocks.listCoordinatedBy.mockResolvedValue([
      { id: 'prj_1', name: 'A' },
      { id: 'prj_2', name: 'B' },
    ]);
    expect(await buildCoordinatorHandoffContext(deps, 'agt-x')).toBeUndefined();
  });

  it("never reveals the creator's project to a share visitor", async () => {
    mocks.listCoordinatedBy.mockResolvedValue([{ id: 'prj_1', name: 'Lobot' }]);

    expect(await buildCoordinatorHandoffContext(deps, 'agt-coord', {} as never)).toBeUndefined();
    expect(mocks.listCoordinatedBy).not.toHaveBeenCalled();
  });

  it('leaves the turn without it when the read fails', async () => {
    mocks.listCoordinatedBy.mockRejectedValue(new Error('db down'));
    expect(await buildCoordinatorHandoffContext(deps, 'agt-x')).toBeUndefined();
  });
});
