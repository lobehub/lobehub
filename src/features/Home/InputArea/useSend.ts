import { TOPIC_AGENT_QUERY, TOPIC_DRAFT_URL, TOPIC_URL } from '@lobechat/const';
import { toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { getDraft, saveDraft } from '@/features/ChatInput/draftStorage';
import type { SendButtonHandler } from '@/features/ChatInput/store/initialState';
import { buildMessageContextSelections } from '@/features/ChatInput/utils/contextSelections';
import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import { useHomeDailyBrief } from '@/hooks/useHomeDailyBrief';
import { usePermission } from '@/hooks/usePermission';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import { agentService } from '@/services/agent';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { fileChatSelectors, useFileStore } from '@/store/file';
import { useHomeStore } from '@/store/home';
import { appendEditorDocument } from '@/utils/appendEditorDocument';

import { useResolvedHomeAgentId } from '../AgentSelect/useResolvedHomeAgentId';
import { markHomeComposerHandoff } from '../composerHandoff';
import { HOME_UPLOAD_CONTEXT_KEY } from './constants';

/**
 * Trim trailing ellipsis the LLM uses on hint placeholders so the sent
 * message doesn't carry the cosmetic suffix.
 */
const stripHintEllipsis = (hint: string): string => hint.replace(/\s*(?:\.{3,}|…)\s*$/, '').trim();

/**
 * Make sure the agent's config is hydrated into `agentMap` before we call
 * `sendMessage`. Without this, sending to an agent the user just picked from
 * the home AgentSelect (and never opened in this session) silently fails:
 * `sendMessage` reaches `getAgentConfigById(agentId)` which returns `undefined`
 * from `agentMap`, the `{ model, provider }` destructure throws, and the
 * surrounding catch swallows it — so the chat page mounts with optimistic
 * messages but the runtime never starts.
 */
const ensureAgentConfigLoaded = async (agentId: string): Promise<void> => {
  const agentState = useAgentStore.getState();
  if (agentState.agentMap[agentId]) return;
  const config = await agentService.getAgentConfigById(agentId);
  if (config) agentState.internal_dispatchAgentMap(agentId, config);
};

type EditorDocument = Record<string, unknown>;

/**
 * Put a refused Home send back in the composer of the conversation it moved to.
 *
 * A Home send does not wait for the run to start: it navigates to the agent's
 * blank conversation and clears the Home editor immediately. When the server
 * then refuses the run (for example, the plan's concurrent-run limit),
 * `sendMessage` restores the text into the editor captured at send time, which
 * is the unmounted Home editor. The conversation composer reads its draft only
 * on mount or on a draft-key change, so without this the message is lost.
 *
 * - The conversation composer is mounted on that blank conversation: write
 *   into it.
 * - Otherwise: save it under the blank-conversation draft key, which the
 *   composer reads when it mounts.
 *
 * Either target may already hold content the user typed there; the refused
 * message is appended after it so neither is lost.
 */
const restoreRefusedSendToConversation = ({
  agentId,
  editorData,
  homeEditor,
}: {
  agentId: string;
  editorData: EditorDocument | undefined;
  /** The Home composer that sent the message; only its identity is compared. */
  homeEditor: unknown;
}) => {
  // A hint-only send has no typed content to give back.
  if (!editorData) return;

  const { activeAgentId, activeTopicId, mainInputEditor } = useChatStore.getState();
  const conversationEditor =
    mainInputEditor && mainInputEditor !== homeEditor ? mainInputEditor : undefined;

  if (conversationEditor && activeAgentId === agentId && !activeTopicId) {
    const current = conversationEditor.getJSONState();
    conversationEditor.setJSONState(
      conversationEditor.getMarkdownContent().trim() && current
        ? appendEditorDocument(current, editorData)
        : editorData,
    );
    return;
  }

  const draftKey = messageMapKey({ agentId, topicId: null });
  const existingDraft = getDraft(draftKey);
  saveDraft(draftKey, existingDraft ? appendEditorDocument(existingDraft, editorData) : editorData);
};

export const useSend = () => {
  const { t } = useTranslation('home');
  const router = useQueryRoute();
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const sendMessage = useChatStore((s) => s.sendMessage);
  const clearChatUploadFileList = useFileStore((s) => s.clearChatUploadFileList);
  const clearChatContextSelections = useFileStore((s) => s.clearChatContextSelections);
  const restoreChatContextSelections = useFileStore((s) => s.restoreChatContextSelections);

  const homeInputLoading = useHomeStore((s) => s.homeInputLoading);

  const inboxAgentId = useAgentStore(builtinAgentSelectors.inboxAgentId);
  const { agentId: selectedAgentId } = useResolvedHomeAgentId();
  const agentId = selectedAgentId;
  const contextSelectionKey = `home:chat:${selectedAgentId ?? 'unresolved'}`;
  const { allowed: canCreateContent } = usePermission('create_content');
  const agentVisibility = useAgentStore((s) =>
    selectedAgentId ? s.agentMap[selectedAgentId]?.visibility : undefined,
  );
  const gatedResourceId =
    selectedAgentId && selectedAgentId !== inboxAgentId && agentVisibility !== 'private'
      ? selectedAgentId
      : undefined;
  const { canUseResource } = useResourceAccess('agent', gatedResourceId);

  // Daily-brief hint paired with the fixed Home greeting. Pressing Enter on an
  // empty input accepts that hint without changing the visible pair.
  const { currentPair } = useHomeDailyBrief();

  const send = useCallback<SendButtonHandler>(
    async ({ getEditorData, getMarkdownContent }) => {
      const { inputMessage, mainInputEditor } = useChatStore.getState();
      // Prefer the live editor content over the cached `inputMessage`.
      // `onMarkdownContentChange` is wired through the editor's async
      // `onChange`, so a fast type-then-Enter sequence can fire before the
      // cache catches up and the empty-message guard would bail incorrectly.
      const typed = (getMarkdownContent?.() ?? inputMessage ?? '').trim();
      const fileList = fileChatSelectors.chatUploadFileList(HOME_UPLOAD_CONTEXT_KEY)(
        useFileStore.getState(),
      );
      const contextList = fileChatSelectors.chatContextSelections(contextSelectionKey)(
        useFileStore.getState(),
      );
      const { sendAsAgent, sendAsGroup, sendAsWrite, sendAsResearch, inputActiveMode } =
        useHomeStore.getState();

      // If the user pressed Enter on an empty input, fall back to the
      // currently displayed daily-brief hint (with cosmetic ellipsis stripped)
      // and rotate the carousel so the next press shows / sends a different
      // pair.
      const hint = currentPair?.hint ? stripHintEllipsis(currentPair.hint) : '';
      const usedHint = !typed && !!hint;
      const message = typed || hint;

      // When falling back to the hint, the editor is empty — but its JSON
      // state still contains root nodes (e.g. `{ type: 'doc' }`), which is
      // truthy under `Object.keys(editorData).length > 0`. That makes the
      // user-message renderer take the RichTextMessage branch and draw
      // nothing, so the chat shows a blank user bubble while the agent
      // happily processes the hint text. Skip editorData in that case so
      // the renderer falls back to the markdown `content`.
      const editorData = usedHint
        ? undefined
        : (getEditorData?.() ?? mainInputEditor?.getJSONState());

      if (!canCreateContent) return;

      if (!inputActiveMode && !canUseResource) return;

      // Require input content (except for default inbox which can have files/context)
      if (!message && fileList.length === 0 && contextList.length === 0) return;

      let submitted = false;
      try {
        const { contextSelections, pageSelections } = buildMessageContextSelections(contextList);

        switch (inputActiveMode) {
          case 'agent': {
            await sendAsAgent({
              contextSelections,
              editorData,
              message,
              pageSelections,
              workspaceSlug: activeWorkspaceSlug,
            });
            submitted = true;
            break;
          }

          case 'group': {
            await sendAsGroup({
              contextSelections,
              editorData,
              message,
              pageSelections,
              workspaceSlug: activeWorkspaceSlug,
            });
            submitted = true;
            break;
          }

          case 'write': {
            await sendAsWrite({
              contextSelections,
              editorData,
              message,
              pageSelections,
              workspaceSlug: activeWorkspaceSlug,
            });
            submitted = true;
            break;
          }

          case 'research': {
            await sendAsResearch(message);
            submitted = true;
            break;
          }

          default: {
            if (!selectedAgentId) return;

            await ensureAgentConfigLoaded(selectedAgentId);

            // The conversation is created by the server, a round trip away: list it now.
            const recentTopic = useHomeStore
              .getState()
              .startRecentTopic({ agentId: selectedAgentId, message });

            void Promise.resolve(
              sendMessage({
                context: {
                  agentId: selectedAgentId,
                  isolatedTopic: true,
                  ...(activeWorkspaceSlug ? { workspaceSlug: activeWorkspaceSlug } : {}),
                },
                contextSelections,
                contexts: contextList,
                editorData,
                files: fileList,
                message,
                onPreflightFailure: () => {
                  restoreChatContextSelections(contextSelectionKey, contextList);
                  restoreRefusedSendToConversation({
                    agentId: selectedAgentId,
                    editorData,
                    homeEditor: mainInputEditor,
                  });
                },
                onTopicCreated: (topicId) => {
                  recentTopic.confirm(topicId);
                  // Same route as the draft, so the conversation stays mounted. The agent
                  // rides along until the topic detail loads and can name it itself.
                  // Synchronous: right after this the send empties the blank conversation
                  // into the new topic, and a transition would paint that empty draft
                  // (the agent's welcome) for a few frames between Home and the messages.
                  router.replace(TOPIC_URL(topicId), {
                    flushSync: true,
                    query: { [TOPIC_AGENT_QUERY]: selectedAgentId },
                    replace: true,
                  });
                },
                pageSelections,
              }),
            ).finally(recentTopic.discard);

            submitted = true;
            // Open the conversation in place, beside the Home sidebar, rather than
            // leaving for the agent's own page; the composer slides down into it.
            markHomeComposerHandoff();
            router.push(TOPIC_DRAFT_URL(selectedAgentId), { replace: true });
          }
        }
      } catch (error) {
        console.error('[home:send]', error);
        toast.error(t('dashboard.submitFailed'));
      } finally {
        // Preserve the complete draft when creation or execution fails. The
        // editor, files and context are one unit from the user's perspective.
        if (submitted) {
          clearChatUploadFileList(HOME_UPLOAD_CONTEXT_KEY);
          clearChatContextSelections(contextSelectionKey);
          mainInputEditor?.clearContent();
        }
      }
    },
    [
      activeWorkspaceSlug,
      sendMessage,
      clearChatContextSelections,
      restoreChatContextSelections,
      clearChatUploadFileList,
      contextSelectionKey,
      router,
      currentPair,
      inboxAgentId,
      selectedAgentId,
      canUseResource,
      canCreateContent,
      t,
    ],
  );

  return {
    agentId,
    contextSelectionKey,
    loading: homeInputLoading,
    send,
  };
};
