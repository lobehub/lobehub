import { toast } from '@lobehub/ui';
import i18next from 'i18next';

import {
  needsSendTimeGit,
  prepareComposerGitSend,
  snapshotDraftGit,
} from '@/features/ChatInput/ControlBar/DraftGit';
import { resolveComposerHandoff } from '@/features/ChatInput/ControlBar/DraftGit/composerHandoff';
import { removeDraftIfContent } from '@/features/ChatInput/draftStorage';
import { type SendButtonHandler } from '@/features/ChatInput/store/initialState';
import { buildMessageContextSelections } from '@/features/ChatInput/utils/contextSelections';
import { checkProjectExecution } from '@/features/Projects/WorkingDirectories/checkExecution';
import { usesGoHarness } from '@/helpers/agentHarness';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { parseCommandsFromEditorData } from '@/store/chat/slices/agentRun/actions/entries/commandBus/parseCommands';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { fileChatSelectors, useFileStore } from '@/store/file';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';

import { type ConversationStore } from '../store';
import { loopForTopic, sendLoopText } from './loopRun';
import { sendUploadedTurn } from './sendVoiceMessage';
import {
  clearSentAttachments,
  type createSendPreflightGate,
  getSendFollowUpMode,
  partitionSendableUploads,
} from './utils';

export interface ComposerSendDeps {
  /** Messages-map key of the conversation the composer shows when Send is pressed. */
  contextKey: string;
  /** Lives as long as the composer, so a Send pressed again waits for this one. */
  gate: ReturnType<typeof createSendPreflightGate>;
  sendMessage: ConversationStore['sendMessage'];
  storeApi: {
    getState: () => Pick<
      ConversationStore,
      'commitScheduledSend' | 'context' | 'scheduledSendAt' | 'displayMessages' | 'dbMessages'
    >;
  };
}

/**
 * Send what the composer held when Send was pressed.
 *
 * Use when:
 * - The conversation composer commits a send (the Send button or Enter)
 *
 * Expects:
 * - The host has already refused sends it blocks (read-only, queue disabled)
 *
 * Returns:
 * - Resolves once the send is handed to the runtime, parked as scheduled, or
 *   abandoned. A send waits before it dispatches (project preflight, a git
 *   step, a scheduling request) while the composer stays live, so everything
 *   it sends is captured up front and nothing it waits on may retarget it.
 */
export const sendComposerDraft = async (
  {
    alternate,
    clearContent,
    getEditorData,
    getMarkdownContent,
  }: Omit<Parameters<SendButtonHandler>[0], 'editor'>,
  { contextKey, gate, sendMessage, storeApi }: ComposerSendDeps,
) => {
  const browserSubmittedAt = performance.now();
  // Get instant values from stores at trigger time
  const fileStore = useFileStore.getState();
  const uploadList = fileChatSelectors.chatUploadFileList(contextKey)(fileStore);
  const currentIsUploading = fileChatSelectors.isUploadingFiles(contextKey)(fileStore);
  const currentContextList = fileChatSelectors.chatContextSelections(contextKey)(fileStore);

  // A failed or cancelled upload has no file to attach. It is left out of the
  // message (its [Image #N] is pruned with it, so the numbers still match the
  // images sent) and stays in the composer to retry or remove.
  const { failed: failedUploads, sendable: currentFileList } = partitionSendableUploads(uploadList);
  // Said only once the send is settled (sent without them, or nothing left to
  // send), never ahead of a return that sends nothing for another reason.
  const notifyFailedUploads = () => {
    if (failedUploads.length === 0) return;
    toast.warning(
      i18next.t('input.uploadFailedNotSent', { count: failedUploads.length, ns: 'chat' }),
    );
  };

  // Get content before clearing
  const message = getMarkdownContent();
  if (!message.trim() && currentFileList.length === 0 && currentContextList.length === 0) {
    // Only failed uploads were attached: the queued send ends with nothing sent.
    notifyFailedUploads();
    return;
  }

  // The draft stays on screen while this send waits below, so a second Send
  // would submit it again. Held only until the send is handed to the runtime:
  // follow-ups typed during generation still go through.
  const releaseSendGate = gate.acquire(contextKey);
  if (!releaseSendGate) return;

  try {
    // Snapshot the whole submission before anything is awaited. The composer
    // stays live meanwhile: the editor, the armed schedule and the open
    // conversation may all belong to a newer draft by the time this resumes.
    const editorData = getEditorData();
    const {
      context: sendContext,
      scheduledSendAt,
      dbMessages,
      displayMessages,
    } = storeApi.getState();
    const branchAtSend =
      sendContext.topicId && !sendContext.isNew && displayMessages?.length
        ? { context: sendContext, dbMessages, displayMessages }
        : undefined;
    const sendKey = messageMapKey(sendContext);

    // What this send may still take out of the composer after an await (see
    // `resolveComposerHandoff`): the editor only while it still shows this
    // draft, and only the attachments and selections that were submitted.
    // A draft the composer left behind is stored under the origin key; it is
    // dropped once the message no longer needs it, so going back does not
    // offer the sent text again.
    const releaseComposer = ({ files }: { files: boolean }) => {
      const handoff = resolveComposerHandoff({
        editorUnchanged: getMarkdownContent() === message,
        stillHere: messageMapKey(storeApi.getState().context) === sendKey,
      });
      if (handoff.clearEditor) clearContent();
      clearSentAttachments(fileStore, contextKey, files ? currentFileList : [], currentContextList);
      return handoff;
    };
    const dropLeftBehindDraft = () => removeDraftIfContent(contextKey, editorData);

    // A rejected preflight has no persisted message to recover from. Keep the
    // composer and attachments intact until the target is usable.
    const chatState = useChatStore.getState();
    const topic = sendContext.topicId
      ? topicSelectors.getTopicById(sendContext.topicId)(chatState)
      : undefined;
    // This is a local control, including while a run is active. It must never
    // become a steer, scheduled message, project operation or upload.
    if (
      !sendContext.agentShareId &&
      !sendContext.topicShareId &&
      usesGoHarness(sendContext.agentId, sendContext.topicId, topic?.metadata?.harness) &&
      (message.trim() === '/compact' ||
        parseCommandsFromEditorData(editorData).some(
          (tag) => tag.category === 'command' && tag.type === 'compact',
        ))
    ) {
      clearContent();
      await chatState.executeCompression(sendContext, '');
      return;
    }
    try {
      await checkProjectExecution(
        topic,
        chatState.isGatewayModeEnabled(sendContext.agentId, sendContext.topicId),
      );
    } catch (error) {
      console.error('Project execution preflight failed', error);
      toast.error(error instanceof Error ? error.message : String(error));
      return;
    }

    notifyFailedUploads();

    // A deferred send was armed from the composer (see `scheduledSendAt`): park
    // the turn as a `scheduled` topic instead of running it. Send stays the
    // single commit action — picking a time never dispatches by itself.
    //
    // The composer is cleared only once the schedule is persisted, unlike the
    // normal path below: a rejected schedule (the picked time just went past,
    // the request failed) leaves no message row to recover the text from, so
    // an up-front clear would simply lose it.
    if (scheduledSendAt) {
      // The scheduled run is created server-side later and cannot switch the
      // picked branch or fork a worktree: refuse rather than drop them.
      if (needsSendTimeGit(snapshotDraftGit(sendContext, editorData))) {
        toast.error(i18next.t('workingDirectory.scheduleGitUnsupported', { ns: 'device' }));
        return;
      }
      // A scheduled send stores its files' ids now, so it waits for its uploads
      // (`shouldQueueSendWhileUploading`); one still uploading came from elsewhere.
      if (currentIsUploading) return;
      const scheduled = await storeApi.getState().commitScheduledSend(message, currentFileList, {
        agentId: sendContext.agentId,
        runAt: scheduledSendAt,
      });
      if (!scheduled) return;
      if (releaseComposer({ files: true }).sendToOrigin) dropLeftBehindDraft();
      return;
    }

    const loop = loopForTopic(chatState, sendContext.topicId, sendContext.threadId);
    if (loop) {
      if (
        currentIsUploading ||
        currentFileList.length ||
        currentContextList.length ||
        needsSendTimeGit(snapshotDraftGit(sendContext, editorData))
      ) {
        toast.error(i18next.t('loop.command.textOnly', { ns: 'chat' }));
        return;
      }
      const preference = userGeneralSettingsSelectors.followUpBehavior(useUserStore.getState());
      const kind =
        (getSendFollowUpMode(alternate, preference) ?? preference) === 'steer'
          ? 'steer'
          : 'followUp';
      try {
        if (!(await sendLoopText(loop, kind, message))) {
          toast.error(i18next.t('loop.command.wait', { ns: 'chat' }));
          return;
        }
        if (releaseComposer({ files: true }).sendToOrigin) dropLeftBehindDraft();
        toast.success(
          i18next.t(kind === 'steer' ? 'loop.command.steer' : 'loop.command.followUp', {
            ns: 'chat',
          }),
        );
      } catch {
        toast.error(i18next.t('taskDetail.followUpFailed', { ns: 'chat' }));
      }
      return;
    }

    const { contextSelections, pageSelections } = buildMessageContextSelections(currentContextList);

    // Uploads still running: the message shows in the conversation now, from the
    // local previews, and is sent once they finish. The composer is free at once.
    if (currentIsUploading) {
      // A send-time git step waits for its uploads (`shouldQueueSendWhileUploading`):
      // one that reaches here came from elsewhere and cannot run the step now.
      if (needsSendTimeGit(snapshotDraftGit(sendContext, editorData))) return;

      const turn = { contextSelections, editorData, message, pageSelections };
      const messageId = useChatStore.getState().sendComposerUploadMessage({
        content: message,
        context: sendContext,
        contextSelections,
        editorData,
        fileIds: currentFileList.map((file) => file.id),
        pageSelections,
        send: (files, { context: targetContext, messageId: optimisticId, signal }) =>
          sendUploadedTurn(
            (params) => sendMessage({ ...params, branchAtSend }),
            { ...turn, files },
            { context: targetContext, optimisticUserMessageId: optimisticId, signal },
          ),
        uploadContextKey: contextKey,
      });
      if (!messageId) return;

      // The upload transaction owns the files from here.
      if (releaseComposer({ files: false }).sendToOrigin) dropLeftBehindDraft();
      return;
    }

    // A branch switch may need confirmation before sending. A worktree send
    // carries its captured device and branch into persistence.
    const gitPrep = await prepareComposerGitSend(sendContext, { editorData });
    if (!gitPrep.ok) return;

    // Clear content now for responsive UX — the parts still owned by this send.
    const handoff = releaseComposer({ files: true });

    // Cmd/Ctrl+Enter during a run sends with the opposite Follow-up behavior.
    const followUpMode = getSendFollowUpMode(
      alternate,
      userGeneralSettingsSelectors.followUpBehavior(useUserStore.getState()),
    );

    releaseSendGate();

    // Fire and forget - send with captured message
    await sendMessage({
      branchAtSend,
      browserSubmittedAt,
      contextSelections,
      ...(followUpMode && { followUpMode }),
      editorData,
      files: currentFileList,
      message,
      ...(gitPrep.firstSendWorktree ? { firstSendWorktree: gitPrep.firstSendWorktree } : {}),
      newTopicWorkingDirectory: gitPrep.newTopicWorkingDirectory,
      // The composer moved on while this send waited: it still goes where it was
      // written, and the copy stored there goes once a message owns it — a
      // refused send keeps it to come back to.
      ...(handoff.sendToOrigin
        ? { conversationContext: sendContext, onMessageAccepted: dropLeftBehindDraft }
        : {}),
      ...(handoff.clearEditor ? {} : { composerKept: true }),
      onMessagePersisted: gitPrep.onMessagePersisted,
      onPreflightFailure: () => {
        const store = useFileStore.getState();
        // The composer was cleared up front; a send rejected before any message
        // owned the content must hand every part of it back — uploads and
        // context selections, not just the editor text the lifecycle restores
        // on its own. Back in their original places, around any failed upload
        // that stayed.
        store.restoreChatUploadFileList(
          contextKey,
          currentFileList,
          uploadList.map((file) => file.id),
        );
        store.restoreChatContextSelections(contextKey, currentContextList);
      },
      pageSelections,
    });
  } finally {
    releaseSendGate();
  }
};
