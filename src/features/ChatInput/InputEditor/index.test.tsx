import { RequestTrigger } from '@lobechat/types';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import InputEditor from './index';

const permission = vi.hoisted(() => ({
  allowed: false,
}));

const platform = vi.hoisted(() => ({
  isMobile: false,
}));

const userSettings = vi.hoisted(() => ({
  enablePasteAutoConvert: true,
}));

const mocks = vi.hoisted(() => {
  const chatInputState = {
    clearInputCompletionError: vi.fn(() => {
      chatInputState.inputCompletionError = undefined;
      chatInputState.inputCompletionErrorDismissed = false;
    }),
    dismissInputCompletionError: vi.fn(() => {
      chatInputState.inputCompletionErrorDismissed = true;
    }),
    getMessages: vi.fn(() => []),
    inputCompletionError: undefined as { message: string } | undefined,
    resolveAlternateSend: undefined as (() => boolean) | undefined,
    inputCompletionErrorDismissed: false,
    pauseInputCompletion: vi.fn((error: { message: string }) => {
      chatInputState.inputCompletionError = error;
      chatInputState.inputCompletionErrorDismissed = false;
    }),
  };

  return {
    chainInputCompletion: vi.fn(),
    chatInputState,
    generateJSON: vi.fn(),
    handleSendButton: vi.fn(),
    inputCompletionConfig: {
      enabled: false,
      model: 'gpt-4o-mini',
      provider: 'openai',
    },
    mention: {
      /** Offer Market skills, which turns the mention menu on. */
      marketSkills: false,
      /** `enabled` of every `MentionSourceSync` render, in order. */
      syncEnabled: [] as boolean[],
    },
    recordTracingFeedback: vi.fn(),
    /** What the editor's `getRootElement()` returns once it is mounted. */
    rootElement: null as HTMLElement | null,
  };
});

type StoreSelector<T = unknown> = (state: Record<PropertyKey, unknown>) => T;

type AutoCompleteProps = {
  onAutoComplete: (params: {
    abortSignal: AbortSignal;
    afterText: string;
    input: string;
    suggestionId: string;
  }) => Promise<string | null>;
};

const getAutoCompleteProps = async (): Promise<AutoCompleteProps> => {
  const { ReactAutoCompletePlugin } = await import('@lobehub/editor');
  const { Editor } = await import('@lobehub/editor/react');
  const autoCompleteCall = vi
    .mocked(Editor.withProps)
    .mock.calls.find(([plugin]) => plugin === ReactAutoCompletePlugin);
  const autoCompleteProps = autoCompleteCall?.[1] as AutoCompleteProps | undefined;

  expect(autoCompleteProps).toBeDefined();

  return autoCompleteProps!;
};

const getEditorProps = async () => {
  const { Editor } = await import('@lobehub/editor/react');
  const props = vi.mocked(Editor).mock.lastCall?.[0] as Record<string, unknown> | undefined;

  expect(props).toBeDefined();

  return props!;
};

const getEditorStyle = async () => {
  const { Editor } = await import('@lobehub/editor/react');
  const props = vi.mocked(Editor).mock.lastCall?.[0] as
    { style?: { fontSize?: number } } | undefined;

  expect(props).toBeDefined();

  return props!.style;
};

vi.mock('@lobechat/const', () => ({
  isDesktop: false,
  TRACING_SCENARIOS: { InputCompletion: 'input_completion' },
}));
vi.mock('@lobechat/heterogeneous-agents', () => ({ HETEROGENEOUS_TYPE_LABELS: {} }));
vi.mock('@lobechat/prompts', () => ({
  chainInputCompletion: mocks.chainInputCompletion,
  escapeXmlAttr: (value: string) => value,
  INPUT_COMPLETION_PROMPT_VERSION: 'v1',
  INPUT_COMPLETION_SCHEMA_NAME: 'InputCompletion',
}));
vi.mock('@lobechat/utils', () => ({
  isRecord: (value: unknown): value is Record<PropertyKey, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value),
  isCommandPressed: vi.fn((event: Partial<KeyboardEvent>) => !!event.metaKey),
  merge: vi.fn((...args) => Object.assign({}, ...args)),
}));
vi.mock('@lobehub/editor', () => ({
  INSERT_MENTION_COMMAND: 'insert-mention',
  ReactAutoCompletePlugin: vi.fn(),
  ReactMathPlugin: vi.fn(),
}));
vi.mock('@lobehub/editor/react', () => {
  const Editor = Object.assign(
    vi.fn(({ content, editable }: { content?: string; editable?: boolean }) => (
      <div data-content={content} data-editable={String(editable)} data-testid="mock-editor" />
    )),
    {
      withProps: vi.fn((plugin, props) => [plugin, props]),
    },
  );

  return {
    Editor,
    useEditorState: vi.fn(() => ({ isEmpty: true })),
  };
});
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  combineKeys: vi.fn(() => 'alt+enter'),
}));
vi.mock('fuse.js', () => ({
  default: class Fuse {
    search() {
      return [];
    }
  },
}));
vi.mock('lexical', () => ({ KEY_ESCAPE_COMMAND: 'escape' }));

vi.mock('@/components/DragUploadZone', () => ({
  usePasteFile: vi.fn(),
  useUploadFiles: () => ({ handleUploadFiles: vi.fn() }),
}));
vi.mock('@/hooks/useEnterToSend', () => ({ useEnterToSend: () => vi.fn(() => false) }));
vi.mock('@/hooks/useIMECompositionEvent', () => ({
  useIMECompositionEvent: () => ({
    compositionProps: {
      onCompositionEnd: vi.fn(),
      onCompositionStart: vi.fn(),
    },
    isComposingRef: { current: false },
  }),
}));
vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ allowed: permission.allowed, reason: '' }),
}));
vi.mock('@/services/chat', () => ({ chatService: { fetchPresetTaskResult: vi.fn() } }));
vi.mock('@/services/aiChat', () => ({
  aiChatService: {
    generateJSON: mocks.generateJSON,
    recordTracingFeedback: mocks.recordTracingFeedback,
  },
}));
vi.mock('@/store/chat', () => ({
  useChatStore: Object.assign(
    <T,>(selector: StoreSelector<T>) => selector({ useFetchTopicDetail: () => {} }),
    {
      getState: () => ({ activeTopicId: undefined }),
    },
  ),
}));
vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: <T,>(selector: StoreSelector<T>) =>
    selector({ isMobile: platform.isMobile }),
}));
vi.mock('../hooks/useChatInputDraft', () => ({
  useChatInputDraft: () => ({ restoreDraft: vi.fn(), saveDraftDebounced: vi.fn() }),
}));
vi.mock('../hooks/useChatInputResourceAccess', () => ({
  useChatInputResourceAccess: () => ({ canUseResource: true, isGroupContext: false }),
}));
vi.mock('@/store/agent', () => ({
  useAgentStore: <T,>(selector: StoreSelector<T>) => selector({}),
}));
vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById: () => () => undefined,
    getAgentModelById: () => () => undefined,
    getAgentModelProviderById: () => () => undefined,
  },
}));
vi.mock('@/store/user', () => {
  const useUserStore = Object.assign(<T,>(selector: StoreSelector<T>) => selector({}), {
    getState: () => ({}),
  });

  return { useUserStore };
});
vi.mock('@/store/user/selectors', () => ({
  systemAgentSelectors: {
    inputCompletion: () => mocks.inputCompletionConfig,
  },
  userGeneralSettingsSelectors: {
    enablePasteAutoConvert: () => userSettings.enablePasteAutoConvert,
  },
  userProfileSelectors: { userId: () => 'user-id' },
}));

vi.mock('../hooks/useAgentId', () => ({ useAgentId: () => 'agent-id' }));
vi.mock('../hooks/useNextMessageGhost', () => ({
  useNextMessageGhost: () => ({
    handleKeyDown: () => false,
    text: undefined,
  }),
}));
vi.mock('../hooks/useChatInputUpload', () => ({ useChatInputUploadKey: () => 'composer-key' }));
vi.mock('../hooks/useLargeFileLocalPath', () => ({
  useLargeFileLocalPath: () => (files: File[]) => files,
}));
vi.mock('../store', () => {
  const editor = {
    dispatchCommand: vi.fn(),
    getRootElement: () => mocks.rootElement,
  };
  const state = {
    disableMention: true,
    disableSlash: true,
    editor,
    expand: false,
    handleSendButton: mocks.handleSendButton,
    slashMenuRef: { current: null },
    slashPlacement: 'top',
    updateMarkdownContent: vi.fn(),
  };

  return {
    useChatInputStore: <T,>(selector: StoreSelector<T>) =>
      selector({ ...state, inputCompletionError: mocks.chatInputState.inputCompletionError }),
    useStoreApi: () => ({
      getState: () => mocks.chatInputState,
      subscribe: vi.fn(() => vi.fn()),
    }),
  };
});
vi.mock('./ActionTag', () => ({
  INSERT_ACTION_TAG_COMMAND: 'insert-action-tag',
  useSlashActionItems: () => [],
}));
vi.mock('./ImageRefTag', () => ({ useImageRefTagSync: vi.fn() }));
vi.mock('./MentionMenu', () => ({ createMentionMenu: vi.fn(() => vi.fn(() => null)) }));
vi.mock('./Placeholder', () => ({
  default: () => <span>placeholder</span>,
}));
vi.mock('./plugins', () => ({
  createChatInputRichPlugins: () => ['rich-plugins'],
}));
vi.mock('./ReferTopic', () => ({ INSERT_REFER_TOPIC_COMMAND: 'insert-refer-topic' }));
vi.mock('./LocalFileTag', () => ({
  INSERT_LOCAL_FILE_TAG_COMMAND: 'insert-local-file-tag',
}));
vi.mock('./useLocalFileTag', () => ({
  useLocalFileTag: () => ({
    enableLocalFileTag: false,
    searchLocalFiles: vi.fn(async () => []),
  }),
}));
vi.mock('@/services/mentionMarketInstall', () => ({
  prepareMentionedMarketAgent: vi.fn(),
  prepareMentionedMarketSkill: vi.fn(),
}));
vi.mock('./marketMentionItems', () => ({
  searchMarketForMention: vi.fn(async () => ({ agents: [], skills: [] })),
  toMarketAgentItem: vi.fn(),
  toMarketSkillItem: vi.fn(),
}));
vi.mock('./useMentionCategories', () => ({
  MentionSourceSync: ({ enabled }: { enabled: boolean }) => {
    mocks.mention.syncEnabled.push(enabled);
    return null;
  },
  useMentionCategories: () => ({
    categories: [],
    market: {
      agentCategory: undefined,
      agentVisibility: 'public',
      agents: false,
      installedAgentSources: new Set(),
      installedSkills: new Set(),
      skillCategory: { icon: null, id: 'skill', label: 'Skills' },
      skills: mocks.mention.marketSkills,
    },
  }),
}));

describe('ChatInput InputEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permission.allowed = false;
    platform.isMobile = false;
    userSettings.enablePasteAutoConvert = true;
    mocks.inputCompletionConfig.enabled = false;
    mocks.mention.marketSkills = false;
    mocks.mention.syncEnabled = [];
    mocks.inputCompletionConfig.model = 'gpt-4o-mini';
    mocks.inputCompletionConfig.provider = 'openai';
    mocks.chatInputState.inputCompletionError = undefined;
    mocks.chatInputState.inputCompletionErrorDismissed = false;
    mocks.rootElement = null;
    mocks.chainInputCompletion.mockReturnValue({
      messages: [],
      schema: {
        name: 'InputCompletion',
        schema: { type: 'object' },
      },
    });
  });

  describe('Cmd/Ctrl+Enter where Enter sends', () => {
    const pressCommandEnter = async () => {
      render(<InputEditor />);
      const { onPressEnter } = (await getEditorProps()) as {
        onPressEnter: (params: { event: Partial<KeyboardEvent> }) => boolean | undefined;
      };
      let handled: boolean | undefined;
      act(() => {
        handled = onPressEnter({ event: { ctrlKey: true, metaKey: true, shiftKey: false } });
      });
      return handled;
    };

    beforeEach(() => {
      mocks.handleSendButton.mockClear();
      mocks.chatInputState.resolveAlternateSend = undefined;
    });

    it('sends the alternate way when the host offers it now', async () => {
      mocks.chatInputState.resolveAlternateSend = () => true;

      expect(await pressCommandEnter()).toBe(true);
      expect(mocks.handleSendButton).toHaveBeenCalledWith({ alternate: true });
    });

    it('breaks the line as before when the host does not offer it now', async () => {
      mocks.chatInputState.resolveAlternateSend = () => false;

      expect(await pressCommandEnter()).toBeUndefined();
      expect(mocks.handleSendButton).not.toHaveBeenCalled();
    });

    it('breaks the line as before when the host has no alternate send', async () => {
      expect(await pressCommandEnter()).toBeUndefined();
      expect(mocks.handleSendButton).not.toHaveBeenCalled();
    });
  });

  it('renders as read-only when create-content permission is denied', () => {
    render(<InputEditor />);

    expect(screen.getByTestId('mock-editor')).toHaveAttribute('data-editable', 'false');
  });

  it('focuses the editor on mount without scrolling the page to it', async () => {
    // A scrolled Home page jumped back to the top when this editor replaced the
    // loading placeholder: the editor's `autoFocus` scrolls the input into view.
    const root = document.createElement('div');
    const focus = vi.spyOn(root, 'focus');
    mocks.rootElement = root;

    const { rerender } = render(<InputEditor />);
    rerender(<InputEditor />);

    expect((await getEditorProps()).autoFocus).toBeUndefined();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  // The phone keyboard opened over the chat as soon as a chat was opened.
  it('does not focus the editor on mount on a phone', () => {
    vi.stubGlobal('__MOBILE__', true);
    const root = document.createElement('div');
    const focus = vi.spyOn(root, 'focus');
    mocks.rootElement = root;

    render(<InputEditor />);

    expect(focus).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('initializes the editor with content captured by a fallback input', () => {
    render(<InputEditor initialContent="typed before the editor loaded" />);

    expect(screen.getByTestId('mock-editor')).toHaveAttribute(
      'data-content',
      'typed before the editor loaded',
    );
  });

  it('always mounts the rich text plugins with markdown shortcuts', async () => {
    render(<InputEditor />);

    const props = await getEditorProps();
    expect(props.plugins).toEqual(['rich-plugins']);
    expect(props.markdownOption).toBeUndefined();
  });

  it('enables the editor markdown-paste option when auto-convert is on', async () => {
    render(<InputEditor />);

    const props = await getEditorProps();
    expect(props.enablePasteMarkdown).toBe(true);
    expect(props.pasteAsPlainText).toBe(true);
  });

  it('disables the editor markdown-paste option when auto-convert is off', async () => {
    userSettings.enablePasteAutoConvert = false;

    render(<InputEditor />);

    const props = await getEditorProps();
    expect(props.enablePasteMarkdown).toBe(false);
    expect(props.pasteAsPlainText).toBe(true);
  });

  it('renders the editor at 16px on mobile', async () => {
    permission.allowed = true;
    platform.isMobile = true;

    render(<InputEditor />);

    expect((await getEditorStyle())?.fontSize).toBe(16);
  });

  it('keeps the editor font size unchanged on desktop', async () => {
    permission.allowed = true;

    render(<InputEditor />);

    expect((await getEditorStyle())?.fontSize).toBeUndefined();
  });

  it('starts the mention source syncs only when the mention menu first opens', async () => {
    // Mentions are rare; opening a conversation must not fetch the menu's
    // market and installed-skill lists or re-render the editor for them.
    mocks.mention.marketSkills = true;
    render(<InputEditor />);

    expect(mocks.mention.syncEnabled).not.toContain(true);

    const { mentionOption } = (await getEditorProps()) as {
      mentionOption?: { items: (search: null) => Promise<unknown> };
    };
    await act(async () => {
      await mentionOption!.items(null);
    });

    expect(mocks.mention.syncEnabled.at(-1)).toBe(true);
  });

  it('tags autocomplete requests with the input completion trigger', async () => {
    permission.allowed = true;
    mocks.inputCompletionConfig.enabled = true;
    mocks.generateJSON.mockResolvedValueOnce({ data: { completion: ' world' } });

    render(<InputEditor />);

    const autoCompleteProps = await getAutoCompleteProps();

    await autoCompleteProps.onAutoComplete({
      abortSignal: new AbortController().signal,
      afterText: '',
      input: 'hello',
      suggestionId: 'suggestion-1',
    });

    expect(mocks.generateJSON).toHaveBeenCalledTimes(1);
    expect(mocks.generateJSON.mock.calls[0][0].metadata).toEqual({
      trigger: RequestTrigger.InputCompletion,
    });
  });

  it('pauses autocomplete after a non-abort generation error', async () => {
    permission.allowed = true;
    mocks.inputCompletionConfig.enabled = true;
    mocks.generateJSON.mockRejectedValueOnce(new Error('InsufficientBudgetForModel'));

    render(<InputEditor />);

    const autoCompleteProps = await getAutoCompleteProps();

    const abortController = new AbortController();
    await expect(
      autoCompleteProps.onAutoComplete({
        abortSignal: abortController.signal,
        afterText: '',
        input: 'hello',
        suggestionId: 'suggestion-1',
      }),
    ).resolves.toBeNull();

    expect(mocks.generateJSON).toHaveBeenCalledTimes(1);
    expect(mocks.chatInputState.inputCompletionError?.message).toBe('InsufficientBudgetForModel');

    await expect(
      autoCompleteProps.onAutoComplete({
        abortSignal: abortController.signal,
        afterText: '',
        input: 'hello again',
        suggestionId: 'suggestion-2',
      }),
    ).resolves.toBeNull();

    expect(mocks.generateJSON).toHaveBeenCalledTimes(1);
  });

  it('keeps autocomplete paused when an older in-flight request resolves after a failure', async () => {
    permission.allowed = true;
    mocks.inputCompletionConfig.enabled = true;

    let resolveOlderRequest!: (value: { data: { completion: string } }) => void;
    mocks.generateJSON
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOlderRequest = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error('InsufficientBudgetForModel'));

    render(<InputEditor />);

    const autoCompleteProps = await getAutoCompleteProps();
    const olderAbortController = new AbortController();
    const newerAbortController = new AbortController();

    const olderCompletion = autoCompleteProps.onAutoComplete({
      abortSignal: olderAbortController.signal,
      afterText: '',
      input: 'older request',
      suggestionId: 'suggestion-1',
    });

    await expect(
      autoCompleteProps.onAutoComplete({
        abortSignal: newerAbortController.signal,
        afterText: '',
        input: 'newer request',
        suggestionId: 'suggestion-2',
      }),
    ).resolves.toBeNull();

    expect(mocks.chatInputState.inputCompletionError?.message).toBe('InsufficientBudgetForModel');

    resolveOlderRequest({ data: { completion: 'older completion' } });

    await expect(olderCompletion).resolves.toBeNull();
    expect(mocks.chatInputState.inputCompletionError?.message).toBe('InsufficientBudgetForModel');
  });

  describe('failures that may pass by themselves', () => {
    const ask = async (props: AutoCompleteProps, signal = new AbortController().signal) =>
      props.onAutoComplete({
        abortSignal: signal,
        afterText: '',
        input: 'hello',
        suggestionId: 'suggestion-1',
      });

    beforeEach(() => {
      permission.allowed = true;
      mocks.inputCompletionConfig.enabled = true;
      mocks.generateJSON.mockReset();
    });

    it('stays quiet until three fail in a row, then pauses with a time to resume', async () => {
      mocks.generateJSON.mockRejectedValue(new Error('Failed to fetch'));
      render(<InputEditor />);
      const props = await getAutoCompleteProps();

      await ask(props);
      await ask(props);
      expect(mocks.chatInputState.pauseInputCompletion).not.toHaveBeenCalled();

      await ask(props);
      expect(mocks.chatInputState.pauseInputCompletion).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Failed to fetch', resumeAt: expect.any(Number) }),
      );
    });

    it('starts counting again after a suggestion succeeds', async () => {
      mocks.generateJSON.mockRejectedValue(new Error('Failed to fetch'));
      render(<InputEditor />);
      const props = await getAutoCompleteProps();

      await ask(props);
      await ask(props);
      mocks.generateJSON.mockResolvedValueOnce({ data: { completion: ' world' } });
      await ask(props);
      await ask(props);
      await ask(props);

      expect(mocks.chatInputState.pauseInputCompletion).not.toHaveBeenCalled();
    });

    it('ignores the failure of a request the user already typed past', async () => {
      const controller = new AbortController();
      mocks.generateJSON.mockImplementation(async () => {
        controller.abort();
        throw new Error('InvalidProviderAPIKey');
      });
      render(<InputEditor />);

      await ask(await getAutoCompleteProps(), controller.signal);

      expect(mocks.chatInputState.pauseInputCompletion).not.toHaveBeenCalled();
    });

    it('resumes by itself once the pause is over', () => {
      vi.useFakeTimers();
      try {
        mocks.chatInputState.inputCompletionError = {
          message: 'Failed to fetch',
          resumeAt: Date.now() + 1000,
        } as { message: string };
        render(<InputEditor />);
        // Mounting itself clears once.
        mocks.chatInputState.clearInputCompletionError.mockClear();

        vi.advanceTimersByTime(999);
        expect(mocks.chatInputState.clearInputCompletionError).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(mocks.chatInputState.clearInputCompletionError).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
