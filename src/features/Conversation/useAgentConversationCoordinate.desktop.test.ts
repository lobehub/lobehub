/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { initialState as initialChatState } from '@/store/chat/initialState';
import { useChatStore } from '@/store/chat/store';
import { useHomeStore } from '@/store/home';
import { useProjectStore } from '@/store/project';
import { PROJECT_LIST_KEY } from '@/store/project/projection';
import { useProjectDirectoryStore } from '@/store/projectWorkingDirectory';

import { useAgentConversationCoordinate } from './useAgentConversationCoordinate.desktop';

const route = vi.hoisted(() => ({
  params: { aid: 'agent-route', topicId: 'topic-route' } as {
    aid?: string;
    gid?: string;
    projectId?: string;
    topicId?: string;
  },
  search: new URLSearchParams('thread=thread-route'),
}));

vi.mock('react-router', () => ({
  useParams: () => route.params,
  useSearchParams: () => [route.search, vi.fn()],
}));

describe('useAgentConversationCoordinate (desktop)', () => {
  beforeEach(() => {
    route.params = { aid: 'agent-route', topicId: 'topic-route' };
    route.search = new URLSearchParams('thread=thread-route');
    useChatStore.setState(
      {
        ...initialChatState,
        activeAgentId: 'agent-global',
        activeThreadId: 'thread-global',
        activeTopicId: 'topic-global',
      },
      false,
    );
  });

  it('uses its own memory-router coordinate when the global pointer belongs to another tab', () => {
    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current).toEqual(['agent-route', 'topic-route', 'thread-route']);
  });

  it('returns the blank conversation coordinate from the route without inheriting a global topic', () => {
    route.params = { aid: 'agent-route' };
    route.search = new URLSearchParams();

    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current).toEqual(['agent-route', null, null]);
  });

  it('resolves the agent from the project topic on project conversation routes', () => {
    route.params = { projectId: 'prj_1', topicId: 'tpc_1' };
    route.search = new URLSearchParams();
    useProjectDirectoryStore.setState(
      {
        projectTopicsMap: {
          prj_1: [{ agentId: 'agent-of-topic', id: 'tpc_1' } as never],
        },
      },
      false,
    );

    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current).toEqual(['agent-of-topic', 'tpc_1', null]);
  });

  /** @example A project opened by slug left the conversation without an agent, so it never loaded. */
  it('resolves the agent when the project route carries its slug', () => {
    route.params = { projectId: 'my-project', topicId: 'tpc_1' };
    route.search = new URLSearchParams();
    useProjectStore.setState(
      {
        projectListMap: { [PROJECT_LIST_KEY]: [{ id: 'prj_1', slug: 'my-project' } as never] },
      },
      false,
    );
    useProjectDirectoryStore.setState(
      { projectTopicsMap: { prj_1: [{ agentId: 'agent-of-topic', id: 'tpc_1' } as never] } },
      false,
    );

    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current).toEqual(['agent-of-topic', 'tpc_1', null]);
  });

  /** @example Review: on desktop the sidebar "+" draft had no agent, so its first send was a no-op. */
  it('takes the agent of a blank project draft from its route', () => {
    route.params = { projectId: 'prj_1' };
    route.search = new URLSearchParams('agent=agent-of-draft&dir=pwd_1');

    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current).toEqual(['agent-of-draft', null, null]);
  });

  it('keeps agent undefined for an unknown project topic instead of falling back to the global pointer', () => {
    route.params = { projectId: 'prj_1', topicId: 'tpc_unknown' };
    route.search = new URLSearchParams();

    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current).toEqual([undefined, 'tpc_unknown', null]);
  });

  it('resolves the agent of a standalone topic route from the topic detail', () => {
    route.params = { topicId: 'tpc_1' };
    route.search = new URLSearchParams();
    useChatStore.setState(
      { topicDetailMap: { tpc_1: { agentId: 'agent-of-topic', id: 'tpc_1' } as never } },
      false,
    );

    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current).toEqual(['agent-of-topic', 'tpc_1', null]);
  });

  /** @example A Home send's draft (`/topic?agent=`), then its first topic before the detail loads. */
  it("resolves a Home send's draft and its new topic from the query's agent", () => {
    route.params = {};
    route.search = new URLSearchParams('agent=agent-home');

    const draft = renderHook(() => useAgentConversationCoordinate());
    expect(draft.result.current).toEqual(['agent-home', null, null]);

    route.params = { topicId: 'tpc_new' };
    const created = renderHook(() => useAgentConversationCoordinate());
    expect(created.result.current).toEqual(['agent-home', 'tpc_new', null]);
  });

  it('resolves a standalone topic from the Recent row before its detail loads', () => {
    route.params = { topicId: 'tpc_2' };
    route.search = new URLSearchParams();
    useHomeStore.setState({
      recentListMap: {
        'sidebar/any/limit:11': [
          {
            agentId: 'agent-recent',
            id: 'tpc_2',
            routePath: '/agent/agent-recent/tpc_2',
            type: 'topic',
          } as never,
        ],
      },
    });

    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current).toEqual(['agent-recent', 'tpc_2', null]);
  });

  it('does not read a group topic route as a standalone topic', () => {
    route.params = { gid: 'grp_1', topicId: 'tpc_1' };
    route.search = new URLSearchParams();
    useChatStore.setState(
      { topicDetailMap: { tpc_1: { agentId: 'agent-of-topic', id: 'tpc_1' } as never } },
      false,
    );

    const { result } = renderHook(() => useAgentConversationCoordinate());

    expect(result.current[0]).toBeUndefined();
  });
});
