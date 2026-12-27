import { INBOX_SESSION_ID } from '@lobechat/const';
import { type AgentGroupDetail } from '@lobechat/types';
import { beforeEach, describe, expect, it } from 'vitest';

import { useAgentStore } from '@/store/agent/store';
import type { QueryRouter } from '@/store/agentGroup/initialState';
import { initialChatGroupState } from '@/store/agentGroup/initialState';
import { useAgentGroupStore } from '@/store/agentGroup/store';
import { initialState as initialChatState } from '@/store/chat/initialState';
import { useChatStore } from '@/store/chat/store';
import { useProjectDirectoryStore } from '@/store/projectWorkingDirectory';

import { resolveActiveConversationCoordinate } from './coordinate';
import { projectActiveConversationCoordinate } from './projectCoordinate';

describe('active conversation projection', () => {
  beforeEach(() => {
    useAgentStore.setState({ activeAgentId: 'agent-old' }, false);
    useAgentGroupStore.setState(initialChatGroupState, false);
    useChatStore.setState(
      {
        ...initialChatState,
        activeAgentId: 'agent-old',
        activeGroupId: undefined,
        activeThreadId: 'thread-old',
        activeTopicId: 'topic-old',
      },
      false,
    );
    useProjectDirectoryStore.setState({ projectTopicsMap: {} }, false);
  });

  it('projects the active tab route into both global stores as one conversation coordinate', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-new', topicId: 'topic-new' },
      resolvedAgentId: 'agent-new',
      url: '/agent/agent-new/topic-new?thread=thread-new',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useAgentStore.getState().activeAgentId).toBe('agent-new');
    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-new',
      activeThreadId: 'thread-new',
      activeTopicId: 'topic-new',
    });
  });

  it('projects a group route without clearing it as a non-conversation page', () => {
    const group: AgentGroupDetail = {
      agents: [],
      createdAt: new Date(),
      id: 'group-new',
      supervisorAgentId: 'supervisor-new',
      title: 'Group New',
      updatedAt: new Date(),
      userId: 'user-1',
    };
    useAgentGroupStore.setState({ groupMap: { [group.id]: group } }, false);
    const coordinate = resolveActiveConversationCoordinate({
      params: { gid: 'group-new', topicId: 'topic-new' },
      url: '/group/group-new/topic-new?thread=thread-new',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'supervisor-new',
      activeGroupId: 'group-new',
      activeThreadId: 'thread-new',
      activeTopicId: 'topic-new',
    });
    expect(useAgentStore.getState().activeAgentId).toBe('supervisor-new');
    expect(useAgentGroupStore.getState().activeGroupId).toBe('group-new');
  });

  it('clears stale group scope when projecting an agent route', () => {
    const router: QueryRouter = { push: () => {} };
    useAgentGroupStore.setState({ activeGroupId: 'group-old', router }, false);
    useChatStore.setState({ activeGroupId: 'group-old' }, false);
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-new' },
      resolvedAgentId: 'agent-new',
      url: '/agent/agent-new/profile',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useAgentGroupStore.getState().activeGroupId).toBeUndefined();
    expect(useAgentGroupStore.getState().router).toBeUndefined();
    expect(useChatStore.getState().activeGroupId).toBeUndefined();
  });

  it('clears group scope when projecting an agent conversation', () => {
    useAgentGroupStore.setState({ activeGroupId: 'group-old' }, false);
    useChatStore.setState(
      {
        activeAgentId: 'agent-old',
        activeGroupId: 'group-old',
        activeThreadId: 'thread-old',
        activeTopicId: 'topic-old',
      },
      false,
    );
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-new', topicId: 'topic-new' },
      resolvedAgentId: 'agent-new',
      url: '/agent/agent-new/topic-new?thread=thread-new',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-new',
      activeGroupId: undefined,
      activeThreadId: 'thread-new',
      activeTopicId: 'topic-new',
    });
  });

  it('clears thread state when an agent profile follows a route-less tab', () => {
    useChatStore.setState(
      {
        activeAgentId: undefined,
        activeGroupId: undefined,
        activeThreadId: 'thread-old',
        activeTopicId: undefined,
      },
      false,
    );
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-new' },
      resolvedAgentId: 'agent-new',
      url: '/agent/agent-new/profile',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-new',
      activeThreadId: undefined,
      activeTopicId: null,
    });
  });

  it('keeps the group scope on a group subpage', () => {
    useAgentGroupStore.setState(
      {
        groupMap: {
          'group-new': {
            agents: [],
            createdAt: new Date(),
            id: 'group-new',
            supervisorAgentId: 'supervisor-new',
            title: 'Group New',
            updatedAt: new Date(),
            userId: 'user-1',
          },
        },
      },
      false,
    );
    const coordinate = resolveActiveConversationCoordinate({
      params: { gid: 'group-new' },
      url: '/group/group-new/profile',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'supervisor-new',
      activeGroupId: 'group-new',
      activeTopicId: null,
    });
  });

  it('clears a previous group conversation when opening another group subpage', () => {
    useChatStore.setState({ activeGroupId: 'group-old' }, false);
    useAgentGroupStore.setState({ activeGroupId: 'group-old' }, false);
    const coordinate = resolveActiveConversationCoordinate({
      params: { gid: 'group-new' },
      url: '/group/group-new/profile',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useChatStore.getState()).toMatchObject({
      activeGroupId: 'group-new',
      activeThreadId: undefined,
      activeTopicId: null,
    });
  });

  it('does not clear an active agent before the group supervisor hydrates', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { gid: 'group-new', topicId: 'topic-new' },
      url: '/group/group-new/topic-new?thread=thread-new',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useAgentStore.getState().activeAgentId).toBe('agent-old');
    expect(useChatStore.getState().activeAgentId).toBe('agent-old');
  });

  it('preserves topic state on a subpage of the same agent', () => {
    useAgentStore.setState({ activeAgentId: 'agent-old' }, false);
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-old' },
      resolvedAgentId: 'agent-old',
      url: '/agent/agent-old/profile',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-old',
      activeThreadId: 'thread-old',
      activeTopicId: 'topic-old',
    });
  });

  it('clears stale conversation state when a different agent subpage becomes active', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-new' },
      resolvedAgentId: 'agent-new',
      url: '/agent/agent-new/profile',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-new',
      activeThreadId: undefined,
      activeTopicId: null,
    });
  });

  it('projects a project conversation route instead of clearing the active conversation', () => {
    useProjectDirectoryStore.setState(
      { projectTopicsMap: { prj_1: [{ agentId: 'agent-new', id: 'tpc_1' } as any] } },
      false,
    );
    const coordinate = resolveActiveConversationCoordinate({
      params: { projectId: 'prj_1', topicId: 'tpc_1' },
      url: '/project/prj_1/topic/tpc_1?thread=thread-new',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useAgentStore.getState().activeAgentId).toBe('agent-new');
    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-new',
      activeGroupId: undefined,
      activeThreadId: 'thread-new',
      activeTopicId: 'tpc_1',
    });
  });

  it('resolves the project agent from the chat topic bucket while project topics hydrate', () => {
    useChatStore.setState(
      {
        topicDataMap: {
          agent_agent_fallback: {
            currentPage: 0,
            hasMore: false,
            items: [{ createdAt: 0, id: 'tpc_1', title: 'Topic', updatedAt: 0 }],
            pageSize: 20,
            total: 1,
          },
        },
      },
      false,
    );
    const coordinate = resolveActiveConversationCoordinate({
      params: { projectId: 'prj_1', topicId: 'tpc_1' },
      url: '/project/prj_1/topic/tpc_1',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useAgentStore.getState().activeAgentId).toBe('agent_fallback');
    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent_fallback',
      activeTopicId: 'tpc_1',
    });
  });

  it('keeps the active agent on a project conversation route without a topic id', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { projectId: 'prj_1' },
      url: '/project/prj_1/topic',
    });

    projectActiveConversationCoordinate(coordinate);

    expect(useAgentStore.getState().activeAgentId).toBe('agent-old');
    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-old',
      activeGroupId: undefined,
      activeThreadId: null,
      activeTopicId: null,
    });
  });

  describe('route-less pages', () => {
    beforeEach(() => {
      useAgentStore.setState({ builtinAgentIdMap: { [INBOX_SESSION_ID]: 'agent-inbox' } }, false);
    });

    it.each([
      ['personal Home', '/', null],
      ['workspace Home', '/acme', 'acme'],
      ['workspace Home with a trailing slash', '/acme/', 'acme'],
    ])('projects the inbox agent on %s', (_label, url, workspaceSlug) => {
      projectActiveConversationCoordinate(
        resolveActiveConversationCoordinate({ params: {}, url, workspaceSlug }),
      );

      expect(useAgentStore.getState().activeAgentId).toBe('agent-inbox');
      expect(useChatStore.getState()).toMatchObject({
        activeAgentId: undefined,
        activeTopicId: undefined,
      });
    });

    it('clears the active agent on a route-less page other than Home', () => {
      useAgentStore.setState({ activeAgentId: 'agent-inbox' }, false);

      projectActiveConversationCoordinate(
        resolveActiveConversationCoordinate({
          params: {},
          url: '/settings',
          workspaceSlug: 'acme',
        }),
      );

      expect(useAgentStore.getState().activeAgentId).toBeUndefined();
    });
  });

  it('projects a standalone topic route onto the agent the topic belongs to', () => {
    projectActiveConversationCoordinate(
      resolveActiveConversationCoordinate({
        params: { topicId: 'tpc_1' },
        topicAgentId: 'agent-new',
        url: '/topic/tpc_1',
      }),
    );

    expect(useAgentStore.getState().activeAgentId).toBe('agent-new');
    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-new',
      activeThreadId: null,
      activeTopicId: 'tpc_1',
    });
  });

  it('selects a standalone topic without clearing the agent while the owner is unknown', () => {
    projectActiveConversationCoordinate(
      resolveActiveConversationCoordinate({ params: { topicId: 'tpc_1' }, url: '/topic/tpc_1' }),
    );

    expect(useAgentStore.getState().activeAgentId).toBe('agent-old');
    expect(useChatStore.getState()).toMatchObject({
      activeAgentId: 'agent-old',
      activeTopicId: 'tpc_1',
    });
  });
});
