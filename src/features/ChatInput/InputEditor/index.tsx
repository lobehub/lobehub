import { isDesktop, TRACING_SCENARIOS } from '@lobechat/const';
import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import {
  chainInputCompletion,
  INPUT_COMPLETION_PROMPT_VERSION,
  INPUT_COMPLETION_SCHEMA_NAME,
} from '@lobechat/prompts';
import { RequestTrigger } from '@lobechat/types';
import { isCommandPressed } from '@lobechat/utils';
import type { IEditor, ISlashMenuOption, ISlashSectionOption } from '@lobehub/editor';
import { INSERT_MENTION_COMMAND, ReactAutoCompletePlugin } from '@lobehub/editor';
import { Editor, useEditorState } from '@lobehub/editor/react';
// oxlint-disable-next-line stylex-migration/no-emotion-styles -- Lexical editor paragraphs take no className
import { createStaticStyles, cx } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import Fuse from 'fuse.js';
import { KEY_ESCAPE_COMMAND } from 'lexical';
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { usePasteFile, useUploadFiles } from '@/components/DragUploadZone';
import { useEnterToSend } from '@/hooks/useEnterToSend';
import { useIMECompositionEvent } from '@/hooks/useIMECompositionEvent';
import { usePermission } from '@/hooks/usePermission';
import { useSingleton } from '@/hooks/useSingleton';
import { aiChatService } from '@/services/aiChat';
import {
  prepareMentionedMarketAgent,
  prepareMentionedMarketSkill,
} from '@/services/mentionMarketInstall';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import {
  systemAgentSelectors,
  userGeneralSettingsSelectors,
  userProfileSelectors,
} from '@/store/user/selectors';
import { isMobileSurface } from '@/utils/mobileSurface';

import { useAgentId } from '../hooks/useAgentId';
import { useChatInputDraft } from '../hooks/useChatInputDraft';
import { useChatInputHistory } from '../hooks/useChatInputHistory';
import { useChatInputResourceAccess } from '../hooks/useChatInputResourceAccess';
import { useChatInputUploadKey } from '../hooks/useChatInputUpload';
import { useEffectiveModel } from '../hooks/useEffectiveModel';
import { useLargeFileLocalPath } from '../hooks/useLargeFileLocalPath';
import { useNextMessageGhost } from '../hooks/useNextMessageGhost';
import { useChatInputStore, useStoreApi } from '../store';
import {
  INSERT_ACTION_TAG_COMMAND,
  type InsertActionTagPayload,
  useSlashActionItems,
} from './ActionTag';
import { useImageRefTagSync } from './ImageRefTag';
import {
  createInputCompletionError,
  getInputCompletionPauseReason,
  INPUT_COMPLETION_COOLDOWN_MS,
  INPUT_COMPLETION_MAX_FAILURES,
  isInputCompletionAbortError,
} from './inputCompletionError';
import InputHistoryPopup, { getHistoryPreviewText } from './InputHistoryPopup';
import { INSERT_LOCAL_FILE_TAG_COMMAND } from './LocalFileTag';
import { searchMarketForMention, toMarketAgentItem, toMarketSkillItem } from './marketMentionItems';
import {
  AGENT_CATEGORY_IDS,
  DEFAULT_MENTION_GROUP_LIMIT,
  limitMentionGroups,
  mergeIntoCategory,
  SEARCH_MENTION_GROUP_LIMIT,
  SKILL_PRECEDING_IDS,
} from './mentionMenuSections';
import { mentionPlainClassName } from './mentionStyle';
import NextMessageGhost from './NextMessageGhost';
import Placeholder, { type PlaceholderVariant } from './Placeholder';
import { createChatInputRichPlugins } from './plugins';
import { INSERT_REFER_TOPIC_COMMAND } from './ReferTopic';
import { useLocalFileTag } from './useLocalFileTag';
import { MentionSourceSync, useMentionCategories } from './useMentionCategories';

const fallback = createStaticStyles(({ css }) => ({
  editor: css`
    p {
      margin-block-end: 0;
    }
  `,
}));

const className = cx(fallback.editor, mentionPlainClassName);

// Single-line dimmed preview of the highlighted history entry, shown through the
// editor's placeholder slot while the input is empty (history popup open).
const ghostStyles = stylex.create({
  root: { overflow: 'hidden', display: 'block', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
});

type MentionOption = ISlashMenuOption | ISlashSectionOption;

const InputEditor = memo<{
  defaultRows?: number;
  initialContent?: string;
  placeholder?: ReactNode;
  placeholderVariant?: PlaceholderVariant;
}>(({ defaultRows = 2, initialContent = '', placeholder, placeholderVariant }) => {
  const { t } = useTranslation('chat');
  const mobile = useServerConfigStore((s) => s.isMobile);
  const [
    editor,
    slashMenuRef,
    send,
    updateMarkdownContent,
    expand,
    slashPlacement,
    isInputCompletionEnabled,
    isInputHistoryEnabled,
    isMentionEnabled,
    isSlashEnabled,
  ] = useChatInputStore((s) => [
    s.editor,
    s.slashMenuRef,
    s.handleSendButton,
    s.updateMarkdownContent,
    s.expand,
    s.slashPlacement ?? 'top',
    s.feature?.inputCompletion ?? true,
    s.feature?.inputHistory ?? true,
    s.feature?.mention ?? true,
    s.feature?.slash ?? true,
  ]);

  const storeApi = useStoreApi();
  const { restoreDraft, saveDraftDebounced } = useChatInputDraft();
  const restoredDraftEditorRef = useRef<IEditor | null>(null);
  const state = useEditorState(editor);
  const { allowed: canCreateContent } = usePermission('create_content');
  // view-level General access on the bound agent/group = full read-only input,
  // matching the workspace-viewer treatment (ChatInputNotice explains why).
  const { canUseResource } = useChatInputResourceAccess();
  const userId = useUserStore(userProfileSelectors.userId);
  const agentId = useAgentId();
  const inputHistoryScope = useMemo(() => ({ agentId, userId }), [agentId, userId]);

  const { compositionProps, isComposingRef } = useIMECompositionEvent();

  const shouldSendOnEnter = useEnterToSend();
  const getMarkdownContent = useCallback(
    () => storeApi.getState().getMarkdownContent(),
    [storeApi],
  );
  const inputHistory = useChatInputHistory({
    editor,
    enabled: isInputHistoryEnabled,
    getMarkdownContent,
    isComposingRef,
    scope: inputHistoryScope,
  });

  const nextMessage = useNextMessageGhost({ editor, isComposingRef, isEmpty: state.isEmpty });

  // --- Category-based mention system ---
  const { categories, market } = useMentionCategories();
  // Mentions are rare, so their source lists load on the first menu open
  // instead of with every conversation (see `MentionSourceSync`).
  const [mentionSourcesRequested, setMentionSourcesRequested] = useState(false);

  // Get agent's model info for vision support check and handle paste upload
  const { model, provider } = useEffectiveModel(agentId);
  const heterogeneousType = useAgentStore(
    (s) => agentByIdSelectors.getAgencyConfigById(agentId)(s)?.heterogeneousProvider?.type,
  );

  const { enableLocalFileTag, searchLocalFiles } = useLocalFileTag();

  const allMentionItems = useMemo(() => categories.flatMap((c) => c.items), [categories]);
  // Before the user types, agents and skills (installed first, then the
  // Market's top entries) show only a few each; typing filters all of them.
  const mentionSections = useMemo<ISlashSectionOption[]>(
    () =>
      limitMentionGroups(categories, DEFAULT_MENTION_GROUP_LIMIT).map((category) => ({
        items: category.items,
        key: `mention-section-${category.id}`,
        label: category.label,
        type: 'section',
      })),
    [categories],
  );

  const fuse = useMemo(
    () =>
      new Fuse(allMentionItems, {
        // Agent labels are ReactNodes (name + role + description), which Fuse
        // skips — their searchable text lives in `metadata.label`/`searchText`.
        keys: ['key', 'label', 'metadata.label', 'metadata.searchText', 'metadata.topicTitle'],
        threshold: 0.3,
      }),
    [allMentionItems],
  );

  const mentionItemsFn = useCallback(
    async (
      search: { leadOffset: number; matchingString: string; replaceableString: string } | null,
    ) => {
      setMentionSourcesRequested(true);
      if (search?.matchingString) {
        const [localFileItems, mentionItems, marketResult] = await Promise.all([
          searchLocalFiles(search.matchingString),
          Promise.resolve(fuse.search(search.matchingString).map((r) => r.item)),
          searchMarketForMention(search.matchingString, market),
        ]);

        const rankByKey = new Map(mentionItems.map((item, index) => [String(item.key), index]));
        let matchedCategories = categories.map((category) => ({
          ...category,
          items: category.items
            .filter((item) => rankByKey.has(String(item.key)))
            .sort(
              (a, b) =>
                (rankByKey.get(String(a.key)) ?? Number.MAX_SAFE_INTEGER) -
                (rankByKey.get(String(b.key)) ?? Number.MAX_SAFE_INTEGER),
            ),
        }));

        // Search reaches beyond the prefetched top entries; uninstalled matches
        // join the same sections as installed ones.
        if (market.agentCategory) {
          matchedCategories = mergeIntoCategory(
            matchedCategories,
            {
              ...market.agentCategory,
              items: marketResult.agents
                .filter((agent) => !market.installedAgentSources.has(agent.identifier))
                .map((agent) => toMarketAgentItem(agent, market.agentVisibility)),
            },
            AGENT_CATEGORY_IDS,
          );
        }
        matchedCategories = mergeIntoCategory(
          matchedCategories,
          {
            ...market.skillCategory,
            items: marketResult.skills
              .filter((skill) => !market.installedSkills.has(skill.identifier))
              .map(toMarketSkillItem),
          },
          SKILL_PRECEDING_IDS,
        );

        const matchedSections = limitMentionGroups(
          matchedCategories,
          SEARCH_MENTION_GROUP_LIMIT,
        ).map((category): ISlashSectionOption => ({
          items: category.items,
          key: `mention-section-${category.id}`,
          label: category.label,
          type: 'section',
        }));

        if (localFileItems.length > 0) {
          return [
            {
              items: localFileItems,
              key: 'mention-section-local-file',
              label: t('mention.category.files'),
              type: 'section',
            },
            ...matchedSections,
          ] satisfies MentionOption[];
        }

        return matchedSections;
      }
      return mentionSections;
    },
    [categories, fuse, market, mentionSections, searchLocalFiles, t],
  );

  const enableMention =
    isMentionEnabled &&
    (allMentionItems.length > 0 || enableLocalFileTag || market.agents || market.skills);
  const heterogeneousName = heterogeneousType
    ? (HETEROGENEOUS_TYPE_LABELS[heterogeneousType] ?? heterogeneousType)
    : undefined;
  // Heterogeneous agents (e.g. Claude Code) don't yet support @-assigning to other agents
  const showAgentAssignmentHint =
    isMentionEnabled &&
    !heterogeneousName &&
    categories.some((category) => category.id === 'agent');
  const uploadContextKey = useChatInputUploadKey();
  const { handleUploadFiles } = useUploadFiles({
    agentId,
    contextKey: uploadContextKey,
    model,
    provider,
  });
  const routeLargeFilesToLocalPaths = useLargeFileLocalPath(agentId, editor);
  const handlePasteFiles = useCallback(
    (files: File[]) => handleUploadFiles(routeLargeFilesToLocalPaths(files)),
    [handleUploadFiles, routeLargeFilesToLocalPaths],
  );

  // Listen to editor's paste event for file uploads
  usePasteFile(editor, handlePasteFiles);
  // Attaching an image inserts no inline reference; references saved in older drafts and
  // messages still follow removals and renumbering.
  useImageRefTagSync(editor);

  useEffect(() => {
    const fn = (e: BeforeUnloadEvent) => {
      if (!state.isEmpty) {
        // set returnValue to trigger alert modal
        // Note: No matter what value is set, the browser will display the standard text
        e.returnValue = 'You are typing something, are you sure you want to leave?';
      }
    };
    window.addEventListener('beforeunload', fn);
    return () => {
      window.removeEventListener('beforeunload', fn);
    };
  }, [state.isEmpty]);

  const enablePasteAutoConvert = useUserStore(userGeneralSettingsSelectors.enablePasteAutoConvert);

  const slashActionItems = useSlashActionItems();
  const slashItems = useCallback(
    async (
      search: { leadOffset: number; matchingString: string; replaceableString: string } | null,
    ) => {
      const actionItems =
        typeof slashActionItems === 'function' ? await slashActionItems(search) : slashActionItems;

      return actionItems;
    },
    [slashActionItems],
  );

  // --- Auto-completion ---
  const inputCompletionConfig = useUserStore(systemAgentSelectors.inputCompletion);
  const isAutoCompleteEnabled = isInputCompletionEnabled && inputCompletionConfig.enabled;

  const activeWorkspaceId = useActiveWorkspaceId();
  const completionFailuresRef = useRef(0);

  // Another model, or a workspace with other keys, may well work.
  useEffect(() => {
    completionFailuresRef.current = 0;
    storeApi.getState().clearInputCompletionError();
  }, [activeWorkspaceId, inputCompletionConfig.model, inputCompletionConfig.provider, storeApi]);

  const completionResumeAt = useChatInputStore((s) => s.inputCompletionError?.resumeAt);
  useEffect(() => {
    if (completionResumeAt === undefined) return;
    const timer = setTimeout(
      () => storeApi.getState().clearInputCompletionError(),
      completionResumeAt - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [completionResumeAt, storeApi]);

  const getMessagesRef = useSingleton(() => ({
    current: storeApi.getState().getMessages,
  }));
  useEffect(() => {
    return storeApi.subscribe((s) => {
      getMessagesRef.current = s.getMessages;
    });
  }, [getMessagesRef, storeApi]);

  // Map each in-flight suggestion to its tracing row so the Tab/Esc/typing
  // callbacks below can report `recordFeedback` against the correct id.
  // Keyed by editor-provided `suggestionId`; entries are dropped on
  // accept/reject (the plugin guarantees one of those eventually fires).
  const tracingIdBySuggestion = useSingleton(() => new Map<string, string>());

  const handleAutoComplete = useCallback(
    async ({
      abortSignal,
      afterText,
      input,
      suggestionId,
    }: {
      abortSignal: AbortSignal;
      afterText: string;
      editor: any;
      input: string;
      selectionType: string;
      suggestionId?: string;
    }): Promise<string | null> => {
      // Skip autocomplete during IME composition (e.g. Chinese input method)
      if (isComposingRef.current) return null;

      if (storeApi.getState().inputCompletionError) return null;

      if (!input.trim()) return null;

      // Skip when cursor is not at end of paragraph — inserting a placeholder
      // mid-text causes nested editor updates that freeze the input
      if (afterText.trim()) return null;

      const config = systemAgentSelectors.inputCompletion(useUserStore.getState());
      const context = getMessagesRef.current?.();
      const { messages, schema } = chainInputCompletion(input, afterText, context);

      const abortController = new AbortController();
      abortSignal.addEventListener('abort', () => abortController.abort());

      const currentTopicId = useChatStore.getState().activeTopicId;

      let envelope: { data?: { completion?: string } | null; tracingId?: string } | null;
      try {
        envelope = (await aiChatService.generateJSON(
          {
            messages,
            metadata: { trigger: RequestTrigger.InputCompletion },
            model: config.model,
            provider: config.provider,
            schema,
            tracing: {
              agentId,
              // Use the user's actual typed text as the row's `input_hint`
              // — the wrapped prompt's first user message is templated and
              // not human-scannable.
              inputHint: input,
              promptVersion: INPUT_COMPLETION_PROMPT_VERSION,
              scenario: TRACING_SCENARIOS.InputCompletion,
              schemaName: INPUT_COMPLETION_SCHEMA_NAME,
              topicId: currentTopicId,
            },
          },
          abortController,
        )) as { data?: { completion?: string } | null; tracingId?: string } | null;
      } catch (error) {
        if (abortSignal.aborted || isInputCompletionAbortError(error)) return null;
        if (storeApi.getState().inputCompletionError) return null;

        const completionError = createInputCompletionError(error);
        if (getInputCompletionPauseReason(completionError) !== 'temporary') {
          storeApi.getState().pauseInputCompletion(completionError);
          return null;
        }

        // Nobody asked for this suggestion, so one that fails is just not shown.
        completionFailuresRef.current += 1;
        if (completionFailuresRef.current >= INPUT_COMPLETION_MAX_FAILURES) {
          completionFailuresRef.current = 0;
          storeApi.getState().pauseInputCompletion({
            ...completionError,
            resumeAt: Date.now() + INPUT_COMPLETION_COOLDOWN_MS,
          });
        }
        return null;
      }

      completionFailuresRef.current = 0;

      if (abortSignal.aborted) return null;

      // Another in-flight request may have failed while this one was waiting.
      // Keep the breaker active and drop this stale suggestion in that race.
      if (storeApi.getState().inputCompletionError) return null;

      const completion = envelope?.data?.completion?.trimEnd();
      if (!completion) return null;

      if (suggestionId && envelope?.tracingId) {
        tracingIdBySuggestion.set(suggestionId, envelope.tracingId);
      }
      return completion;
    },
    [agentId, getMessagesRef, isComposingRef, storeApi, tracingIdBySuggestion],
  );

  const handleSuggestionAccepted = useCallback(
    ({
      acceptedText,
      suggestionId,
      visibleMs,
    }: {
      acceptedText: string;
      suggestionId: string;
      visibleMs: number;
    }) => {
      const tracingId = tracingIdBySuggestion.get(suggestionId);
      if (!tracingId) return;
      tracingIdBySuggestion.delete(suggestionId);
      aiChatService
        .recordTracingFeedback({
          data: { acceptedText, visibleMs },
          signal: 'positive',
          source: 'autocomplete_tab',
          tracingId,
        })
        .catch((err) => {
          console.warn('[InputCompletion] recordFeedback (accepted) failed', err);
        });
    },
    [tracingIdBySuggestion],
  );

  const handleSuggestionRejected = useCallback(
    ({
      reason,
      suggestionId,
      visibleMs,
    }: {
      reason: 'cursor-move' | 'typing' | 'esc' | 'blur' | 'other';
      suggestionId: string;
      visibleMs: number;
    }) => {
      const tracingId = tracingIdBySuggestion.get(suggestionId);
      if (!tracingId) return;
      tracingIdBySuggestion.delete(suggestionId);
      // IME composition starts by dispatching KEY_ESCAPE_COMMAND from this
      // component (see onCompositionStart below); that arrives here with
      // reason='esc' but it isn't a real reject — recode as neutral so the
      // signal isn't poisoned for CJK input users.
      const isImeClear = reason === 'esc' && isComposingRef.current;
      const signal: 'positive' | 'negative' | 'neutral' =
        !isImeClear && reason === 'esc' ? 'negative' : 'neutral';
      const source = isImeClear ? 'autocomplete_ime' : `autocomplete_${reason}`;
      aiChatService
        .recordTracingFeedback({
          data: { reason, visibleMs },
          signal,
          source,
          tracingId,
        })
        .catch((err) => {
          console.warn('[InputCompletion] recordFeedback (rejected) failed', err);
        });
    },
    [isComposingRef, tracingIdBySuggestion],
  );

  const autoCompletePlugin = useMemo(
    () =>
      isAutoCompleteEnabled
        ? Editor.withProps(ReactAutoCompletePlugin, {
            delay: 600,
            onAutoComplete: handleAutoComplete,
            onSuggestionAccepted: handleSuggestionAccepted,
            onSuggestionRejected: handleSuggestionRejected,
          })
        : null,
    [isAutoCompleteEnabled, handleAutoComplete, handleSuggestionAccepted, handleSuggestionRejected],
  );

  // --- Stable mentionOption & slashOption to prevent infinite re-render on paste ---
  const mentionMarkdownWriter = useCallback((mention: any) => {
    if (mention.metadata?.type === 'topic') {
      return `<refer_topic name="${mention.metadata.topicTitle}" id="${mention.metadata.topicId}" />`;
    }
    // localFile references are their own node (LocalFileTagNode) and serialize
    // via that plugin's always-registered markdown writer — they never reach this
    // generic mention writer, which is only wired up when mentionOption is enabled.
    return `<mention name="${mention.label}" id="${mention.metadata.id}" />`;
  }, []);

  const mentionOnSelect = useCallback((editor: any, option: any) => {
    if (option.metadata?.type === 'topic') {
      editor.dispatchCommand(INSERT_REFER_TOPIC_COMMAND, {
        topicId: option.metadata.topicId as string,
        topicTitle: String(option.metadata.topicTitle ?? option.label),
      });
    } else if (option.metadata?.type === 'skill' || option.metadata?.type === 'tool') {
      const payload: InsertActionTagPayload = {
        category: option.metadata.actionCategory as 'skill' | 'agentSkill' | 'tool',
        label: String(option.label),
        type: String(option.metadata.actionType),
      };
      editor.dispatchCommand(INSERT_ACTION_TAG_COMMAND, payload);
      if (option.metadata.marketSkill) prepareMentionedMarketSkill(payload.type);
    } else if (option.metadata?.type === 'localFile') {
      editor.dispatchCommand(INSERT_LOCAL_FILE_TAG_COMMAND, {
        isDirectory: !!option.metadata.isDirectory,
        name: String(option.metadata.name ?? option.label),
        path: String(option.metadata.path ?? ''),
      });
    } else {
      // Ready a Market agent (its hidden copy and Market skills) as soon as it is
      // picked; the send then only waits for what is still unfinished.
      if (typeof option.metadata?.marketIdentifier === 'string') {
        prepareMentionedMarketAgent(
          option.metadata.marketIdentifier,
          option.metadata.marketVisibility === 'private' ? 'private' : 'public',
        );
      }
      // Agent options carry a ReactNode label; the chip needs the plain name
      // kept in `metadata.label`. Other types (member) still use `label` itself.
      editor.dispatchCommand(INSERT_MENTION_COMMAND, {
        label: String(option.metadata?.label ?? option.label),
        metadata: option.metadata,
      });
    }
  }, []);

  const mentionOption = useMemo(
    () =>
      enableMention
        ? {
            items: mentionItemsFn,
            markdownWriter: mentionMarkdownWriter,
            maxLength: 50,
            onSelect: mentionOnSelect,
          }
        : undefined,
    [enableMention, mentionItemsFn, mentionMarkdownWriter, mentionOnSelect],
  );

  const slashOption = useMemo(
    () => (isSlashEnabled ? { items: slashItems } : undefined),
    [isSlashEnabled, slashItems],
  );

  const plugins = useMemo(() => {
    const basePlugins = createChatInputRichPlugins({ inputSlots: true, linkPlugin: false });

    return autoCompletePlugin ? [...basePlugins, autoCompletePlugin] : basePlugins;
  }, [autoCompletePlugin]);

  const handleEditorInit = useCallback(
    (editor: IEditor) => {
      const saved = storeApi.getState()._savedEditorState;
      storeApi.setState({ _savedEditorState: undefined, editor });
      if (saved) {
        requestAnimationFrame(() => {
          editor.setDocument('json', saved);
        });
        return;
      }

      if (restoredDraftEditorRef.current === editor) return;
      restoredDraftEditorRef.current = editor;

      requestAnimationFrame(() => {
        restoreDraft(editor);
      });
    },
    [restoreDraft, storeApi],
  );

  // Focus once on mount, like the editor's `autoFocus`, but without scrolling to
  // the input. `autoFocus` calls a plain `focus()`, so the browser brings the input
  // back into view. On Home this editor replaces a loading placeholder once its
  // chunk arrives, and a page the user had already scrolled jumped back to the top.
  // A phone never focuses it: the keyboard would open over the chat.
  const autoFocusedRef = useRef(false);
  useEffect(() => {
    if (autoFocusedRef.current || isMobileSurface()) return;
    const root = editor?.getRootElement();
    if (!root) return;
    autoFocusedRef.current = true;
    root.focus({ preventScroll: true });
  }, [editor]);

  const ghostMarkdown = inputHistory.ghostMarkdown;

  return (
    <>
      <MentionSourceSync enabled={mentionSourcesRequested} />
      <InputHistoryPopup
        activeIndex={inputHistory.popup.activeIndex}
        container={(slashMenuRef as any)?.current ?? null}
        entries={inputHistory.popup.entries}
        open={inputHistory.popup.open}
        onClose={inputHistory.close}
        onHover={inputHistory.setActiveIndex}
        onSelect={inputHistory.confirm}
      />
      <Editor
        pasteAsPlainText
        className={className}
        content={initialContent}
        editable={canCreateContent && canUseResource}
        editor={editor}
        getPopupContainer={() => (slashMenuRef as any)?.current ?? null}
        {...{ slashPlacement }}
        enablePasteMarkdown={enablePasteAutoConvert}
        mentionOption={mentionOption}
        plugins={plugins}
        slashOption={slashOption}
        type={'text'}
        variant={'chat'}
        placeholder={
          ghostMarkdown !== undefined ? (
            <span {...stylex.props(ghostStyles.root)}>{getHistoryPreviewText(ghostMarkdown)}</span>
          ) : nextMessage.text ? (
            <NextMessageGhost text={nextMessage.text} />
          ) : (
            (placeholder ?? (
              <Placeholder
                heterogeneousName={heterogeneousName}
                showAgentAssignmentHint={showAgentAssignmentHint}
                variant={placeholderVariant}
              />
            ))
          )
        }
        style={{
          fontSize: mobile ? 16 : undefined,
          minHeight: defaultRows > 1 ? defaultRows * 23 : undefined,
        }}
        onCompositionEnd={({ event }) => compositionProps.onCompositionEnd(event)}
        onInit={handleEditorInit}
        onBlur={() => {
          saveDraftDebounced.flush();
        }}
        onChange={() => {
          updateMarkdownContent();
          inputHistory.handleEditorChange();
          saveDraftDebounced();
        }}
        onCompositionStart={({ event }) => {
          compositionProps.onCompositionStart(event);
          // Clear autocomplete placeholder nodes before IME composition starts —
          // composing next to placeholder inline nodes freezes the editor.
          if (isAutoCompleteEnabled) {
            editor?.dispatchCommand(
              KEY_ESCAPE_COMMAND,
              new KeyboardEvent('keydown', { key: 'Escape' }),
            );
          }
        }}
        onContextMenu={async ({ event: e, editor }) => {
          if (isDesktop) {
            e.preventDefault();
            const { electronSystemService } = await import('@/services/electron/system');

            const selectionText = editor.getSelectionDocument('markdown') as unknown as string;

            await electronSystemService.showContextMenu('editor', {
              selectionText: selectionText || undefined,
            });
          }
        }}
        onKeyDown={({ event }) => {
          if (inputHistory.handleKeyDown(event)) return true;
          if (nextMessage.handleKeyDown(event)) return true;
        }}
        onPressEnter={({ event: e }) => {
          // While the history popup is open, Enter confirms the highlighted entry
          // instead of sending. onPressEnter runs before onKeyDown for Enter, so
          // returning true here also prevents a newline / send.
          if (inputHistory.popup.open) {
            inputHistory.confirm();
            return true;
          }
          if (e.shiftKey || isComposingRef.current) return;
          // In fullscreen mode, Enter inserts newline; only Cmd/Ctrl+Enter sends
          if (expand) {
            if (isCommandPressed(e)) {
              send();
              return true;
            }
            return;
          }
          if (shouldSendOnEnter(e)) {
            send();
            return true;
          }
          // Where Enter sends, Cmd/Ctrl+Enter breaks the line — unless the host
          // offers the alternate send now (a conversation with a run going).
          if (isCommandPressed(e) && storeApi.getState().resolveAlternateSend?.()) {
            send({ alternate: true });
            return true;
          }
        }}
      />
    </>
  );
});

InputEditor.displayName = 'InputEditor';

export default InputEditor;
