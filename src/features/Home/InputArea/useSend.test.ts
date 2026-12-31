/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getDraft, saveDraft } from '@/features/ChatInput/draftStorage';
import type { SendButtonHandler } from '@/features/ChatInput/store/initialState';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { useSend } from './useSend';

const routerMock = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
}));

const sendMessageMock = vi.hoisted(() => vi.fn());
const clearContentMock = vi.hoisted(() => vi.fn());
const clearChatUploadFileListMock = vi.hoisted(() => vi.fn());
const clearChatContextSelectionsMock = vi.hoisted(() => vi.fn());
const restoreChatContextSelectionsMock = vi.hoisted(() => vi.fn());
const messageErrorMock = vi.hoisted(() => vi.fn());

const chatState = vi.hoisted(() => ({
  activeAgentId: '' as string,
  activeTopicId: undefined as string | undefined,
  inputMessage: 'hello',
  mainInputEditor: {
    clearContent: clearContentMock,
    getJSONState: vi.fn(() => ({ type: 'doc' })),
  } as Record<string, unknown>,
  sendMessage: sendMessageMock,
}));
const homeEditor = chatState.mainInputEditor;

const fileState = vi.hoisted(() => ({
  chatContextSelectionsByContext: {} as Record<string, any[]>,
  chatUploadFileList: [],
  clearChatContextSelections: clearChatContextSelectionsMock,
  clearChatUploadFileList: clearChatUploadFileListMock,
  restoreChatContextSelections: restoreChatContextSelectionsMock,
}));

const recentTopicMock = vi.hoisted(() => ({ confirm: vi.fn(), discard: vi.fn() }));

const homeState = vi.hoisted(() => ({
  agentGroups: [],
  homeInputLoading: false,
  inputActiveMode: null as any,
  isAgentListInit: true,
  pinnedAgents: [],
  privateAgentGroups: [],
  privatePinnedAgents: [],
  privateUngroupedAgents: [],
  sendAsAgent: vi.fn(),
  sendAsGroup: vi.fn(),
  sendAsResearch: vi.fn(),
  sendAsWrite: vi.fn(),
  startRecentTopic: vi.fn(() => recentTopicMock),
  ungroupedAgents: [] as any[],
}));

const agentState = vi.hoisted(() => ({
  agentMap: {
    agt_inbox: {},
  } as Record<string, any>,
  inboxAgentId: 'agt_inbox',
  internal_dispatchAgentMap: vi.fn(),
}));

const CACHE_SCOPE = vi.hoisted(() => 'user-1:personal');

const globalState = vi.hoisted(() => ({
  systemStatus: {
    homeSelectedAgentIdByScope: {} as Record<string, string>,
  },
  updateSystemStatus: vi.fn(),
}));

const homeDailyBriefState = vi.hoisted(() => ({
  advance: vi.fn(),
  currentIndex: 0,
  currentPair: undefined as { hint: string; welcome: string } | undefined,
  pairs: [] as { hint: string; welcome: string }[],
}));

const activeWorkspaceSlugMock = vi.hoisted(() => ({
  value: null as string | null,
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { error: messageErrorMock },
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ allowed: true, reason: '' }),
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => activeWorkspaceSlugMock.value,
}));

vi.mock('@/hooks/useQueryRoute', () => ({
  useQueryRoute: () => routerMock,
}));

vi.mock('@/hooks/useHomeDailyBrief', () => ({
  useHomeDailyBrief: () => homeDailyBriefState,
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: Object.assign(
    (selector: (state: typeof agentState) => unknown) => selector(agentState),
    {
      getState: () => agentState,
    },
  ),
}));

vi.mock('@/store/agent/selectors', () => ({
  builtinAgentSelectors: {
    inboxAgentId: (state: typeof agentState) => state.inboxAgentId,
  },
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: typeof globalState) => unknown) => selector(globalState),
}));

vi.mock('@/store/global/selectors', () => ({
  systemStatusSelectors: {
    homeSelectedAgentId: (scope: string) => (state: typeof globalState) =>
      state.systemStatus.homeSelectedAgentIdByScope[scope],
  },
}));

vi.mock('@/libs/swr/useCacheScope', () => ({
  useCacheScope: () => CACHE_SCOPE,
}));

vi.mock('@/store/chat', () => {
  const useChatStore = (selector: (state: typeof chatState) => unknown) => selector(chatState);
  useChatStore.getState = () => chatState;

  return { useChatStore };
});

vi.mock('@/store/file', () => {
  const useFileStore = (selector: (state: typeof fileState) => unknown) => selector(fileState);
  useFileStore.getState = () => fileState;

  return {
    fileChatSelectors: {
      chatContextSelections: (contextKey: string) => (state: typeof fileState) =>
        state.chatContextSelectionsByContext[contextKey] ?? [],
      chatUploadFileList: (contextKey: string) => (state: typeof fileState) =>
        contextKey === 'home' ? state.chatUploadFileList : [],
    },
    useFileStore,
  };
});

vi.mock('@/store/home', () => {
  const useHomeStore = (selector: (state: typeof homeState) => unknown) => selector(homeState);
  useHomeStore.getState = () => homeState;

  return { useHomeStore };
});

describe('Home InputArea useSend', () => {
  beforeEach(() => {
    routerMock.push.mockReset();
    routerMock.replace.mockReset();
    sendMessageMock.mockReset();
    homeState.startRecentTopic.mockClear();
    recentTopicMock.confirm.mockReset();
    recentTopicMock.discard.mockReset();
    clearContentMock.mockReset();
    clearChatUploadFileListMock.mockReset();
    clearChatUploadFileListMock.mockImplementation(
      (contextKey: string, submittedIds?: string[]) => {
        if (contextKey !== 'home') return;
        fileState.chatUploadFileList = submittedIds
          ? fileState.chatUploadFileList.filter(
              (file: { id: string }) => !submittedIds.includes(file.id),
            )
          : [];
      },
    );
    clearChatContextSelectionsMock.mockReset();
    restoreChatContextSelectionsMock.mockReset();
    messageErrorMock.mockReset();
    homeDailyBriefState.advance.mockReset();
    homeDailyBriefState.currentPair = undefined;
    chatState.inputMessage = 'hello';
    chatState.activeAgentId = '';
    chatState.activeTopicId = undefined;
    chatState.mainInputEditor = homeEditor;
    localStorage.clear();
    fileState.chatContextSelectionsByContext = {};
    fileState.chatUploadFileList = [];
    homeState.inputActiveMode = null;
    homeState.ungroupedAgents = [];
    globalState.systemStatus.homeSelectedAgentIdByScope = {};
    delete agentState.agentMap.agt_custom;
    activeWorkspaceSlugMock.value = null;
  });

  it('opens cold homepage sends in place and routes them to the created topic', async () => {
    const { result } = renderHook(() => useSend());
    const params: Parameters<SendButtonHandler>[0] = {
      clearContent: vi.fn(),
      editor: {} as Parameters<SendButtonHandler>[0]['editor'],
      getEditorData: () => undefined,
      getMarkdownContent: () => 'hello',
    };

    await act(async () => {
      await result.current.send(params);
    });

    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        context: { agentId: 'agt_inbox', isolatedTopic: true },
        message: 'hello',
        onTopicCreated: expect.any(Function),
      }),
    );
    // In place, beside the Home sidebar: the draft page names its agent until the topic exists.
    expect(routerMock.push).toHaveBeenCalledWith('/topic?agent=agt_inbox', { replace: true });

    const sentPayload = sendMessageMock.mock.calls[0][0];

    sentPayload.onPreflightFailure();
    expect(restoreChatContextSelectionsMock).toHaveBeenCalledWith('home:chat:agt_inbox', []);

    await act(async () => {
      await sentPayload.onTopicCreated('tpc_created');
    });

    expect(routerMock.replace).toHaveBeenCalledWith('/topic/tpc_created', {
      flushSync: true,
      query: { agent: 'agt_inbox' },
      replace: true,
    });
  });

  it('lists the conversation in Recent from the send until its topic exists', async () => {
    let settle!: () => void;
    sendMessageMock.mockReturnValue(new Promise<void>((resolve) => (settle = resolve)));
    const { result } = renderHook(() => useSend());

    await act(async () => {
      await result.current.send({
        clearContent: vi.fn(),
        editor: {} as Parameters<SendButtonHandler>[0]['editor'],
        getEditorData: () => undefined,
        getMarkdownContent: () => 'hello',
      });
    });
    expect(homeState.startRecentTopic).toHaveBeenCalledWith({
      agentId: 'agt_inbox',
      message: 'hello',
    });
    expect(recentTopicMock.discard).not.toHaveBeenCalled();

    sendMessageMock.mock.calls[0][0].onTopicCreated('tpc_created');
    expect(recentTopicMock.confirm).toHaveBeenCalledWith('tpc_created');

    await act(async () => settle());
    expect(recentTopicMock.discard).toHaveBeenCalledTimes(1);
  });

  describe('when the server refuses the run after Home navigated away', () => {
    // ROOT CAUSE:
    //
    // A Home send navigates to the agent's blank conversation and clears the
    // Home editor without waiting for the run. When the server then refuses the
    // run (for example, the plan's concurrent-run limit), `sendMessage` restores
    // the text into the editor captured at send time — the unmounted Home
    // editor. The conversation composer reads its draft only on mount, so
    // before the fix the refusal notice showed over an empty composer.
    const paragraph = (text: string) => ({ children: [{ text, type: 'text' }], type: 'paragraph' });
    const doc = (...texts: string[]) => ({
      root: { children: texts.map(paragraph), type: 'root' },
    });
    const typedDraft = doc('hello');
    const blankKey = 'main_agt_inbox_new';

    const sendAndGetRefusal = async () => {
      const { result } = renderHook(() => useSend());
      await act(async () => {
        await result.current.send({
          clearContent: vi.fn(),
          editor: {} as Parameters<SendButtonHandler>[0]['editor'],
          getEditorData: () => typedDraft,
          getMarkdownContent: () => 'hello',
        });
      });
      return sendMessageMock.mock.calls[0][0].onPreflightFailure as () => void;
    };

    const mountConversationEditor = (content = '') => {
      const editor = {
        getJSONState: vi.fn(() => (content ? doc(content) : doc())),
        getMarkdownContent: vi.fn(() => content),
        setJSONState: vi.fn(),
      };
      chatState.activeAgentId = 'agt_inbox';
      chatState.mainInputEditor = editor;
      return editor;
    };

    it('writes the message into the mounted conversation composer', async () => {
      const refuse = await sendAndGetRefusal();
      const conversationEditor = mountConversationEditor();

      refuse();

      expect(conversationEditor.setJSONState).toHaveBeenCalledWith(typedDraft);
    });

    it('saves the message as the blank-conversation draft before the composer mounts', async () => {
      const refuse = await sendAndGetRefusal();

      refuse();

      expect(blankKey).toBe(messageMapKey({ agentId: 'agt_inbox', topicId: null }));
      expect(getDraft(blankKey)).toEqual(typedDraft);
    });

    it('appends the message after what the conversation composer already holds', async () => {
      const refuse = await sendAndGetRefusal();
      const conversationEditor = mountConversationEditor('an earlier draft');

      refuse();

      expect(conversationEditor.setJSONState).toHaveBeenCalledWith(
        doc('an earlier draft', 'hello'),
      );
    });

    it('appends the message to an existing blank-conversation draft', async () => {
      saveDraft(blankKey, doc('an earlier draft'));
      const refuse = await sendAndGetRefusal();

      refuse();

      expect(getDraft(blankKey)).toEqual(doc('an earlier draft', 'hello'));
    });

    it('saves a draft instead of filling the composer of another topic', async () => {
      const refuse = await sendAndGetRefusal();
      const conversationEditor = mountConversationEditor();
      chatState.activeTopicId = 'tpc_other';

      refuse();

      expect(conversationEditor.setJSONState).not.toHaveBeenCalled();
      expect(getDraft(blankKey)).toEqual(typedDraft);
    });
  });

  it('sends chat-mode messages to the Agent selected on Home', async () => {
    globalState.systemStatus.homeSelectedAgentIdByScope = { [CACHE_SCOPE]: 'agt_custom' };
    homeState.ungroupedAgents = [{ id: 'agt_custom', type: 'agent' }];
    agentState.agentMap.agt_custom = {};

    const { result } = renderHook(() => useSend());
    const params: Parameters<SendButtonHandler>[0] = {
      clearContent: vi.fn(),
      editor: {} as Parameters<SendButtonHandler>[0]['editor'],
      getEditorData: () => undefined,
      getMarkdownContent: () => 'hello custom agent',
    };

    await act(async () => {
      await result.current.send(params);
    });

    expect(result.current.agentId).toBe('agt_custom');
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        context: { agentId: 'agt_custom', isolatedTopic: true },
        message: 'hello custom agent',
      }),
    );
    expect(routerMock.push).toHaveBeenCalledWith('/topic?agent=agt_custom', { replace: true });
  });

  it('captures the active workspace slug in default homepage sends', async () => {
    activeWorkspaceSlugMock.value = 'team';
    const { result } = renderHook(() => useSend());
    const params: Parameters<SendButtonHandler>[0] = {
      clearContent: vi.fn(),
      editor: {} as Parameters<SendButtonHandler>[0]['editor'],
      getEditorData: () => undefined,
      getMarkdownContent: () => 'hello',
    };

    await act(async () => {
      await result.current.send(params);
    });

    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        context: { agentId: 'agt_inbox', isolatedTopic: true, workspaceSlug: 'team' },
      }),
    );
  });

  it('sends the fixed placeholder hint without advancing the Home greeting', async () => {
    homeDailyBriefState.currentPair = {
      hint: '看下 Bug #14153 + #14112 Agent 手机端不同步/不显示...',
      welcome: 'welcome',
    };
    chatState.inputMessage = '';

    const { result } = renderHook(() => useSend());
    const params: Parameters<SendButtonHandler>[0] = {
      clearContent: vi.fn(),
      editor: {} as Parameters<SendButtonHandler>[0]['editor'],
      // Empty editor still returns a non-null JSON state; this would
      // previously be forwarded as editorData and blank the rendered
      // user bubble.
      getEditorData: () => ({ type: 'doc' }),
      getMarkdownContent: () => '',
    };

    await act(async () => {
      await result.current.send(params);
    });

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const sentPayload = sendMessageMock.mock.calls[0][0];
    expect(sentPayload.message).toBe('看下 Bug #14153 + #14112 Agent 手机端不同步/不显示');
    expect(sentPayload.editorData).toBeUndefined();
    expect(homeDailyBriefState.advance).not.toHaveBeenCalled();
  });

  it('passes context selections through starter agent mode sends', async () => {
    homeState.inputActiveMode = 'agent';
    activeWorkspaceSlugMock.value = 'team';
    fileState.chatContextSelectionsByContext = {
      'home:chat:agt_inbox': [
        {
          content: 'const selected = true;',
          filePath: 'src/example.ts',
          id: 'code-selection',
          lineRange: { endLine: 12, startLine: 10 },
          preview: 'src/example.ts:10-12',
          source: 'code',
          title: 'src/example.ts:10-12',
          workingDirectory: '/repo',
        },
      ],
    };

    const { result } = renderHook(() => useSend());
    const params: Parameters<SendButtonHandler>[0] = {
      clearContent: vi.fn(),
      editor: {} as Parameters<SendButtonHandler>[0]['editor'],
      getEditorData: () => ({ type: 'doc' }),
      getMarkdownContent: () => 'use this selection',
    };

    await act(async () => {
      await result.current.send(params);
    });

    expect(homeState.sendAsAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        contextSelections: [
          expect.objectContaining({
            content: 'const selected = true;',
            filePath: 'src/example.ts',
            lineRange: { endLine: 12, startLine: 10 },
            source: 'code',
          }),
        ],
        message: 'use this selection',
        workspaceSlug: 'team',
      }),
    );
    expect(clearChatContextSelectionsMock).toHaveBeenCalledWith('home:chat:agt_inbox');
  });
});
