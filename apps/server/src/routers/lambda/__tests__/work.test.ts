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

// serverDatabase middleware calls getServerDB(); stub it (the WorkModel mock
// below ignores the db handle anyway).
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

// RBAC gate → instead of enforcing a real permission, throw a sentinel that
// carries the required permission code. This makes each write procedure's
// declared gate observable end-to-end: whichever code a procedure passes
// through surfaces as `GATE:<code>`, so the test asserts procedure → permission
// mapping rather than just the set of codes requested at module load.
vi.mock('@/business/server/trpc-middlewares/rbacPermission', () => ({
  withScopedPermission: vi.fn(function (code: string) {
    return () => {
      throw new Error(`GATE:${code}`);
    };
  }),
}));

const mockDeleteTaskWork = vi.fn();
const mockDeleteWork = vi.fn();
const mockRegisterTask = vi.fn();
const mockRegisterDocument = vi.fn();
const mockHandleSkillToolResult = vi.fn();
const mockListByConversation = vi.fn();

vi.mock('@/database/models/work', () => ({
  WorkModel: vi.fn(function () {
    return {
      deleteTaskWork: mockDeleteTaskWork,
      deleteWork: mockDeleteWork,
      handleSkillToolResult: mockHandleSkillToolResult,
      listByConversation: mockListByConversation,
      registerDocument: mockRegisterDocument,
      registerTask: mockRegisterTask,
    };
  }),
}));

// Imported after the mocks above are registered.
const { workRouter } = await import('../work');

const createCaller = () =>
  workRouter.createCaller({ serverDB: {}, userId: 'user-1', workspaceId: 'ws-1' } as any);

describe('workRouter — per-procedure write permission gates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('registerDocument gates on document:update (aligned with document mutations)', async () => {
    await expect(
      createCaller().registerDocument({
        changeType: 'created',
        documentId: 'doc-1',
        toolIdentifier: 'lobe-agent-documents',
        toolName: 'tool',
      }),
    ).rejects.toThrow('GATE:document:update');
    // The gate short-circuits before the model mutation runs.
    expect(mockRegisterDocument).not.toHaveBeenCalled();
  });

  it('registerTask gates on agent:update (aligned with task mutations)', async () => {
    await expect(
      createCaller().registerTask({
        changeType: 'created',
        toolIdentifier: 'lobe-task',
        toolName: 'tool',
      }),
    ).rejects.toThrow('GATE:agent:update');
    expect(mockRegisterTask).not.toHaveBeenCalled();
  });

  it('deleteTaskWork gates on agent:update (aligned with task mutations)', async () => {
    await expect(createCaller().deleteTaskWork({ taskId: 'task-1' })).rejects.toThrow(
      'GATE:agent:update',
    );
    expect(mockDeleteTaskWork).not.toHaveBeenCalled();
  });

  it('handleSkillToolResult keeps the general agent:update workspace-write gate', async () => {
    await expect(
      createCaller().handleSkillToolResult({ provider: 'linear', toolName: 'createIssue' }),
    ).rejects.toThrow('GATE:agent:update');
    expect(mockHandleSkillToolResult).not.toHaveBeenCalled();
  });

  it('deleteWork gates on agent:update (workspace write, like other Work mutations)', async () => {
    await expect(createCaller().deleteWork({ id: 'work-1' })).rejects.toThrow('GATE:agent:update');
    expect(mockDeleteWork).not.toHaveBeenCalled();
  });

  it('read-only list procedures stay ungated', async () => {
    mockListByConversation.mockResolvedValue([]);
    await expect(createCaller().listByConversation({})).resolves.toEqual([]);
    expect(mockListByConversation).toHaveBeenCalledTimes(1);
  });

  it('the topic PR link and dismiss endpoints gate on topic:update', async () => {
    await expect(
      createCaller().linkTopicPullRequest({
        source: 'manual',
        topicId: 't1',
        url: 'https://github.com/a/b/pull/1',
      }),
    ).rejects.toThrow('GATE:topic:update');
    await expect(
      createCaller().setTopicPullRequestDismissed({
        dismissed: true,
        identifier: 'a/b#1',
        topicId: 't1',
      }),
    ).rejects.toThrow('GATE:topic:update');
  });
});
