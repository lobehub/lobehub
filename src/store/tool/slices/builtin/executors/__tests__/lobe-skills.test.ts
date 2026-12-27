import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cloudSandboxService } from '@/services/cloudSandbox';

import { skillsExecutor } from '../lobe-skills';

vi.mock('@lobechat/builtin-skills', () => ({ builtinSkills: [] }));
vi.mock('@/helpers/skillFilters', () => ({ filterBuiltinSkills: () => [] }));
vi.mock('@/services/cloudSandbox', () => ({ cloudSandboxService: { callTool: vi.fn() } }));
vi.mock('@/services/skill', () => ({
  agentSkillService: {
    getByName: async (name: string) => ({ id: name, identifier: name }),
    readResource: async (id: string) => ({ content: `Reference for ${id}` }),
  },
}));
vi.mock('@/store/agent', () => ({
  getAgentStoreState: () => ({
    agentMap: {
      member: { plugins: ['member-skill'] },
      supervisor: { plugins: ['supervisor-skill'] },
    },
  }),
}));
vi.mock('@/store/chat', () => ({
  getChatStoreState: () => ({
    dbMessagesMap: {
      group_agent_group_topic_member: [
        { metadata: { selectedSkillIds: ['selected-skill'] }, role: 'user' },
      ],
      main_agent_topic: [{ metadata: { selectedSkillIds: ['main-skill'] }, role: 'user' }],
      page_agent_doc: [
        {
          editorData: {
            root: {
              children: [{ actionCategory: 'skill', actionType: 'page-skill', type: 'action-tag' }],
            },
          },
          role: 'user',
        },
      ],
      task_agent_topic: [{ metadata: { selectedSkillIds: ['task-skill'] }, role: 'user' }],
    },
  }),
  useChatStore: { getState: () => ({ activeTopicId: 'test-topic' }) },
}));

describe('Web Skills conversation selection', () => {
  it('uses the group member profile and selections from its conversation', async () => {
    const context = {
      agentId: 'supervisor',
      groupId: 'group',
      messageId: 'message',
      scope: 'group_agent',
      subAgentId: 'member',
      topicId: 'topic',
    };
    const read = (id: string) =>
      skillsExecutor.invoke('readReference', { id, path: 'guide.md' }, context);

    expect(await read('member-skill')).toMatchObject({ success: true });
    expect(await read('supervisor-skill')).toMatchObject({ success: false });
    expect(await read('selected-skill')).toMatchObject({ success: true });
  });

  it.each([
    { scope: 'task', topicId: 'topic' },
    { documentId: 'doc', scope: 'page' },
  ])('reads a reference selected in the $scope conversation', async (context) => {
    const id = `${context.scope}-skill`;
    const read = (skill: string) =>
      skillsExecutor.invoke(
        'readReference',
        { id: skill, path: 'guide.md' },
        { ...context, agentId: 'agent', messageId: 'message' },
      );

    expect(await read(id)).toMatchObject({ content: `Reference for ${id}`, success: true });
    expect(await read('main-skill')).toMatchObject({ success: false });
  });
});

describe.each(['runCommand', 'execScript'] as const)('Web Skills %s recreation', (api) => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([true, false])('warns when sandbox transport success is %s', async (success) => {
    vi.mocked(cloudSandboxService.callTool).mockResolvedValue({
      error: success ? undefined : { message: 'missing input file' },
      result: { exitCode: success ? 0 : 1, stdout: 'command output' },
      sessionExpiredAndRecreated: true,
      success,
    });

    const result = await skillsExecutor.invoke(
      api,
      { command: 'cat /tmp/input', description: 'Read input' },
      { messageId: 'test-message', operationId: 'test-operation' },
    );

    expect(result.content).toContain('sandbox session expired and was recreated');
    expect(result.content).toContain(success ? 'command output' : 'missing input file');
    expect(result.success).toBe(success);
    if (success) expect(result.state).toMatchObject({ sessionExpiredAndRecreated: true });
  });
});

describe('Web Skills cloud sandbox commands', () => {
  const context = { agentId: 'agent', messageId: 'message', topicId: 'topic' };

  beforeEach(() => {
    vi.mocked(cloudSandboxService.callTool).mockReset();
  });

  it('reports a command that outlived its wait as still running, not as exit 0', async () => {
    vi.mocked(cloudSandboxService.callTool).mockResolvedValue({
      result: { commandId: 'cmd-1', running: true, stdout: 'partial' },
      success: true,
    } as never);

    const result = await skillsExecutor.invoke(
      'runCommand',
      { command: 'sleep 90', description: 'Wait', timeout: 5000 },
      context,
    );

    expect(cloudSandboxService.callTool).toHaveBeenCalledWith(
      'runCommand',
      expect.objectContaining({ command: 'sleep 90', timeout: 5000 }),
      { topicId: 'test-topic' },
    );
    expect(result.state).toMatchObject({ exitCode: undefined, shellId: 'cmd-1', success: true });
  });

  it('reads a still-running command by its shell id until it finishes', async () => {
    vi.mocked(cloudSandboxService.callTool)
      .mockResolvedValueOnce({
        result: { output: 'step 1', running: true, success: true },
        success: true,
      } as never)
      .mockResolvedValueOnce({
        result: { exitCode: 0, output: 'done', running: false },
        success: true,
      } as never);
    const poll = () => skillsExecutor.invoke('getCommandOutput', { shell_id: 'cmd-1' }, context);

    const first = await poll();
    expect(cloudSandboxService.callTool).toHaveBeenCalledWith(
      'getCommandOutput',
      { commandId: 'cmd-1' },
      { topicId: 'test-topic' },
    );
    expect(first.state).toMatchObject({ exitCode: undefined, shellId: 'cmd-1' });

    const second = await poll();
    expect(second).toMatchObject({ state: { exitCode: 0 }, success: true });
    expect(second.content).toContain('done');
  });
});
