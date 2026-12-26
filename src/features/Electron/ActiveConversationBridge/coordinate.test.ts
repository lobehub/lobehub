import { describe, expect, it } from 'vitest';

import { buildActiveConversationUrl, resolveActiveConversationCoordinate } from './coordinate';

describe('active conversation coordinate', () => {
  it('resolves a workspace topic route and preserves unrelated URL state when changing topic', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-a', topicId: 'topic-a' },
      resolvedAgentId: 'agent-a',
      url: '/team/agent/agent-a/topic-a?thread=thread-a&mode=single#message-a',
    });

    expect(coordinate).toMatchObject({
      agentBasePath: '/team/agent/agent-a',
      agentId: 'agent-a',
      isConversation: true,
      routeAgentId: 'agent-a',
      threadId: 'thread-a',
      topicId: 'topic-a',
    });
    expect(buildActiveConversationUrl(coordinate, 'topic-b', null)).toBe(
      '/team/agent/agent-a/topic-b?mode=single#message-a',
    );
  });

  it('does not interpret an agent subpage as a conversation route', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'agent-a' },
      resolvedAgentId: 'agent-a',
      url: '/agent/agent-a/profile?thread=stale',
    });

    expect(coordinate.isConversation).toBe(false);
    expect(coordinate.topicId).toBeNull();
    expect(coordinate.threadId).toBeNull();
  });

  it('resolves group routes and keeps subsequent topic navigation in the group route', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { gid: 'group-a', topicId: 'topic-a' },
      url: '/team/group/group-a/topic-a?thread=thread-a',
    });

    expect(coordinate).toMatchObject({
      groupBasePath: '/team/group/group-a',
      groupId: 'group-a',
      isConversation: true,
      threadId: 'thread-a',
      topicId: 'topic-a',
    });
    expect(buildActiveConversationUrl(coordinate, 'topic-b', null)).toBe(
      '/team/group/group-a/topic-b',
    );
  });

  it('resolves a project conversation route and keeps topic navigation in the project route', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { projectId: 'prj_1', topicId: 'tpc_1' },
      url: '/project/prj_1/topic/tpc_1?thread=thread-a',
    });

    expect(coordinate).toMatchObject({
      isConversation: true,
      projectBasePath: '/project/prj_1/topic',
      projectId: 'prj_1',
      threadId: 'thread-a',
      topicId: 'tpc_1',
    });
    expect(buildActiveConversationUrl(coordinate, 'tpc_2', null)).toBe(
      '/project/prj_1/topic/tpc_2',
    );
  });

  it('keeps the workspace prefix in the project conversation base path', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { projectId: 'prj_1', topicId: 'tpc_1' },
      url: '/acme/project/prj_1/topic/tpc_1',
    });

    expect(coordinate.projectBasePath).toBe('/acme/project/prj_1/topic');
    expect(buildActiveConversationUrl(coordinate, 'tpc_2', null)).toBe(
      '/acme/project/prj_1/topic/tpc_2',
    );
  });

  it('resolves the route root when the project slug is literally "project"', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { projectId: 'project', topicId: 'tpc_1' },
      url: '/project/project/topic/tpc_1',
    });

    expect(coordinate).toMatchObject({
      isConversation: true,
      projectBasePath: '/project/project/topic',
      projectId: 'project',
      topicId: 'tpc_1',
    });
    expect(buildActiveConversationUrl(coordinate, 'tpc_2', null)).toBe(
      '/project/project/topic/tpc_2',
    );
  });

  it('resolves a project conversation route without a topic id', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { projectId: 'prj_1' },
      url: '/project/prj_1/topic',
    });
    expect(coordinate).toMatchObject({
      isConversation: true,
      projectBasePath: '/project/prj_1/topic',
      projectId: 'prj_1',
      topicId: null,
    });
    expect(buildActiveConversationUrl(coordinate, 'tpc_2', null)).toBe(
      '/project/prj_1/topic/tpc_2',
    );
  });

  it('keeps the resolved agent id on an agent subpage', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'friendly-name' },
      resolvedAgentId: 'agt_persisted',
      url: '/agent/friendly-name/profile',
    });

    expect(coordinate).toMatchObject({
      agentId: 'agt_persisted',
      isConversation: false,
      routeAgentId: 'friendly-name',
    });
  });

  it('retains the group id on a group subpage', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { gid: 'group-a' },
      url: '/group/group-a/profile',
    });

    expect(coordinate).toMatchObject({
      groupId: 'group-a',
      isConversation: false,
    });
  });

  it('does not treat an agent named group as a group route', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { aid: 'group', topicId: 'topic-a' },
      url: '/agent/group/topic-a',
    });

    expect(coordinate.groupBasePath).toBeUndefined();
    expect(buildActiveConversationUrl(coordinate, 'topic-b', null)).toBe('/agent/group/topic-b');
  });

  it('ignores non-agent routes even when another segment is named agent', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: {},
      url: '/marketplace/agent/example',
    });

    expect(coordinate.routeAgentId).toBeUndefined();
    expect(coordinate.isConversation).toBe(false);
  });

  it('resolves a standalone topic route with the agent the topic belongs to', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { topicId: 'tpc_1' },
      topicAgentId: 'agent-a',
      url: '/team/topic/tpc_1?thread=thread-a',
      workspaceSlug: 'team',
    });

    expect(coordinate).toMatchObject({
      agentBasePath: '/team/agent/agent-a',
      agentId: 'agent-a',
      isConversation: true,
      threadId: 'thread-a',
      topicBasePath: '/team/topic',
      topicId: 'tpc_1',
    });
    expect(coordinate.routeAgentId).toBeUndefined();
    // Another topic stays on a topic page; a new conversation continues in the agent chat.
    expect(buildActiveConversationUrl(coordinate, 'tpc_2', null)).toBe('/team/topic/tpc_2');
    expect(buildActiveConversationUrl(coordinate, null, null)).toBe('/team/agent/agent-a');
  });

  it('keeps a standalone topic a conversation before its agent is known', () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: { topicId: 'tpc_1' },
      url: '/topic/tpc_1',
    });

    expect(coordinate).toMatchObject({
      agentId: undefined,
      isConversation: true,
      topicBasePath: '/topic',
      topicId: 'tpc_1',
    });
  });

  it("resolves a Home send's draft from the agent its query names", () => {
    const coordinate = resolveActiveConversationCoordinate({
      params: {},
      topicAgentId: 'agent-a',
      url: '/team/topic?agent=agent-a',
      workspaceSlug: 'team',
    });

    expect(coordinate).toMatchObject({
      agentBasePath: '/team/agent/agent-a',
      agentId: 'agent-a',
      isConversation: true,
      topicBasePath: '/team/topic',
      topicId: null,
    });
    // The send's topic opens on the topic page, beside the Home sidebar.
    expect(buildActiveConversationUrl(coordinate, 'tpc_1', null)).toBe(
      '/team/topic/tpc_1?agent=agent-a',
    );
  });

  it('does not read a bare /topic without an agent as a conversation', () => {
    const coordinate = resolveActiveConversationCoordinate({ params: {}, url: '/topic' });

    expect(coordinate.isConversation).toBe(false);
  });
});
