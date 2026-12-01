// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

// `X-Workspace-Id` is verified against `workspace_members` in production. This
// suite builds its caller context by hand (and usually mocks the database), so a
// membership lookup is not part of what it asserts: the builder and the scoped
// role gate keep their pre-verification behaviour here. Real verification is
// covered by `workspaceAuth.test.ts` and `workspaceScope.content.test.ts`.
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { authedProcedure } = await import('@/libs/trpc/lambda');
  const { trpc } = await import('@/libs/trpc/lambda/init');
  const passThrough = trpc.middleware(async (opts: any) => opts.next());

  return {
    ...actual,
    lobeWorkspaceAuth: passThrough,
    requireWorkspaceRoleWhenScoped: () => passThrough,
    wsCompatProcedure: authedProcedure,
  };
});

const mocks = vi.hoisted(() => ({
  createTopic: vi.fn(),
  findById: vi.fn(),
  findManageableById: vi.fn(),
  resolveProjectTopicSandbox: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/business/server/trpc-middlewares/rbacPermission', () => ({
  withScopedPermission: vi.fn(function () {
    return (opts: any) => opts.next({ ctx: opts.ctx });
  }),
}));

vi.mock('@/database/models/project', () => ({
  ProjectModel: vi.fn(function () {
    return { findById: mocks.findById, findManageableById: mocks.findManageableById };
  }),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn(function () {
    return { create: mocks.createTopic };
  }),
}));

vi.mock('@/server/services/aiAgent/pipeline/precreatedTopic', () => ({
  createAgentConfigResolver: vi.fn(),
  resolvePrecreatedTopicSnapshot: vi.fn(async () => ({ snapshot: { model: 'gpt' } })),
}));

vi.mock('@/server/services/sandbox/projectPlacement', () => ({
  resolveProjectTopicSandbox: mocks.resolveProjectTopicSandbox,
}));

vi.mock('../_helpers/conversationResourceGuard', () => ({
  assertCanUseConversationTargets: vi.fn(),
  assertCanUseTopicTargets: vi.fn(),
  assertCanViewTopicTargets: vi.fn(),
}));

const { projectWorkingDirectoryRouter } = await import('../projectWorkingDirectory');

const caller = () =>
  projectWorkingDirectoryRouter.createCaller({ userId: 'member', workspaceId: 'ws-1' } as never);
const input = { agentId: 'coordinator', projectId: 'project-1', title: 'Plan the launch' };

describe('projectWorkingDirectory.createProjectTopic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createTopic.mockImplementation(async (value) => ({ id: 'topic-1', ...value }));
    mocks.resolveProjectTopicSandbox.mockResolvedValue({});
  });

  it('lets a workspace member who can read the project start a conversation in it', async () => {
    mocks.findById.mockResolvedValue({ id: 'project-1', userId: 'creator' });
    mocks.findManageableById.mockResolvedValue(null);

    const result = await caller().createProjectTopic(input);

    expect(result.data).toEqual(
      expect.objectContaining({ agentId: 'coordinator', projectId: 'project-1' }),
    );
  });

  it('rejects a project the caller cannot read', async () => {
    mocks.findById.mockResolvedValue(null);

    await expect(caller().createProjectTopic(input)).rejects.toThrow(
      'Project not found or access denied',
    );
    expect(mocks.createTopic).not.toHaveBeenCalled();
  });

  // The topic is written before any run, so a repository the project has must
  // be on it from the start — otherwise the first message runs in an empty sandbox.
  it("starts the conversation in the project's repository", async () => {
    mocks.findById.mockResolvedValue({ id: 'project-1', userId: 'creator' });
    mocks.resolveProjectTopicSandbox.mockResolvedValue({
      sandboxEnvironmentId: 'env-repo',
      sandboxWorkingDirectory: 'projects/atlas/repo',
    });

    await caller().createProjectTopic({ ...input, environmentId: 'env-repo' });

    expect(mocks.resolveProjectTopicSandbox).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'coordinator',
        projectId: 'project-1',
        workspaceId: 'ws-1',
      }),
    );
    expect(mocks.createTopic).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          sandboxEnvironmentId: 'env-repo',
          sandboxWorkingDirectory: 'projects/atlas/repo',
        },
        model: 'gpt',
      }),
    );
  });

  it("starts in an empty working directory when asked to go without the project's environment", async () => {
    mocks.findById.mockResolvedValue({ id: 'project-1', userId: 'creator' });
    mocks.resolveProjectTopicSandbox.mockResolvedValue({ sandboxEnvironmentId: 'env-repo' });

    await caller().createProjectTopic({ ...input, withoutEnvironment: true });

    expect(mocks.resolveProjectTopicSandbox).not.toHaveBeenCalled();
    expect(mocks.createTopic).toHaveBeenCalledWith(
      expect.not.objectContaining({
        metadata: expect.objectContaining({ sandboxEnvironmentId: expect.anything() }),
      }),
    );
  });
});
