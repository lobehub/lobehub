import type { ContextSelection } from '@lobechat/types';
import { ChatInput, ChatInputActionBar, SendButton, useEditor } from '@lobehub/editor/react';
import { Button, Flexbox, Tag, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { $getRoot } from 'lexical';
import { ChevronDownIcon, MessageCirclePlus, SquareDashedMousePointer } from 'lucide-react';
import type { ReactNode } from 'react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AttachmentUploadButton } from '@/features/AttachmentInput';
import OpStatusTray from '@/features/Conversation/ChatInput/OpStatusTray';
import QueueTray from '@/features/Conversation/ChatInput/QueueTray';
import RunSlotQueueActivity, {
  selectWaitingRunSlot,
} from '@/features/Conversation/ChatInput/RunSlotQueueActivity';
import { useConversationChatInputUiState } from '@/features/Conversation/ChatInput/useConversationChatInputUiState';
import { useConversationResourceAccess } from '@/features/Conversation/hooks/useConversationResourceAccess';
import type { RestoredInput } from '@/features/Conversation/Messages/components/MessageActionBar/actions/buildRestoredInput';
import { useConversationStore } from '@/features/Conversation/store';
import { EditorCanvas } from '@/features/EditorCanvas';
import {
  getAttachmentFileIdsFromEditor,
  hasIncompleteEditorAttachments,
  insertFilesIntoEditor,
} from '@/features/EditorCanvas/editorAttachments';
import { useEnterToSend } from '@/hooks/useEnterToSend';
import { useChatStore } from '@/store/chat';

import { useComposerFocus } from './useComposerFocus';
import { useFollowUpQueue } from './useFollowUpQueue';

const selectionStyles = stylex.create({
  bar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    paddingBlockStart: '4px',
  },
  name: {
    display: 'inline-block',
    overflow: 'hidden',
    maxWidth: '180px',
    textOverflow: 'ellipsis',
    verticalAlign: 'bottom',
    whiteSpace: 'nowrap',
  },
  selector: {
    overflow: 'hidden',
    maxWidth: 'min(360px, 65vw)',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  tagBadge: {
    paddingBlock: '0',
    paddingInline: '4px',
    borderRadius: '4px',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  thumbnail: {
    display: 'block',
    maxWidth: 'min(360px, 65vw)',
    maxHeight: '200px',
    marginBlockEnd: '4px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '6px',
    objectFit: 'contain',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  url: {
    overflow: 'hidden',
    fontSize: '12px',
    color: cssVar.colorTextQuaternary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

export interface FeedbackInputProps {
  /** Optional external context selections (e.g. picked DOM elements) attached to the next message. */
  contextSelections?: ContextSelection[];
  /** Acceptance's in-flow topic rail starts with the composer visible. The
      floating Topic drawer keeps its compact, opt-in default. */
  defaultExpanded?: boolean;
  /** Hide the collapse affordance when the hosting surface intentionally pins
      the composer open, as Acceptance's in-flow right rail does. */
  disableCollapse?: boolean;
  /** Extra action controls rendered in the composer's bottom-left action bar. */
  extraLeftActions?: ReactNode;
  /** Expand and focus the composer whenever this changes — the floating drawer
      opened by "Continue chat" wants the input hot, while read-first surfaces
      keep the compact, opt-in default. */
  focusRequest?: number;
  /** Called once external `contextSelections` have been submitted with a message. */
  onContextSelectionsConsumed?: () => void;
  /** Called when hovering or leaving an external context selection chip. */
  onHoverContextSelection?: (id: string | null) => void;
  /** Called once `pendingFiles` have been inserted into the editor. */
  onPendingFilesConsumed?: () => void;
  /** Called when the user dismisses an external context selection chip. */
  onRemoveContextSelection?: (id: string) => void;
  /** Files queued by the host (e.g. element screenshots) to insert into the editor. */
  pendingFiles?: File[];
}

const FeedbackInput = memo<FeedbackInputProps>(
  ({
    contextSelections,
    defaultExpanded = false,
    disableCollapse = false,
    extraLeftActions,
    focusRequest,
    onContextSelectionsConsumed,
    onHoverContextSelection,
    onPendingFilesConsumed,
    onRemoveContextSelection,
    pendingFiles,
  }) => {
    const { t } = useTranslation('chat');
    const editor = useEditor();
    const sendMessage = useConversationStore((s) => s.sendMessage);
    const stopGenerating = useConversationStore((s) => s.stopGenerating);
    const context = useConversationStore((s) => s.context);
    const isWaitingRunSlot = useChatStore((s) => Boolean(selectWaitingRunSlot(context)(s)));
    const pendingRestoreRef = useRef<RestoredInput | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [editorReady, setEditorReady] = useState(false);
    const [hasContent, setHasContent] = useState(false);
    const [hasAttachments, setHasAttachments] = useState(false);
    const [uploadingAttachments, setUploadingAttachments] = useState(false);
    const { collapse, expand, expanded, handleEditorInit, reveal } = useComposerFocus({
      defaultExpanded,
      editor,
      focusRequest,
    });
    const shouldSendOnEnter = useEnterToSend();
    // Task follow-ups send into the shared agent's topic — view-only members
    // can watch the run but get no reply composer.
    const { canUseResource } = useConversationResourceAccess();

    // Follow-ups queued behind the running run are listed above the composer,
    // like the main chat input, so they can be edited, sent now or deleted.
    const { composerExpanded, hasQueuedMessages } = useFollowUpQueue({
      editor,
      enabled: canUseResource,
      expanded,
      reveal,
    });

    // Hold the send while an inline image is still uploading: its node still
    // carries the local `blob:` preview URL, and sending would hand the agent
    // a link it can never open. Also hold while the topic is already queued for
    // a run slot so server admission doesn't reject a duplicate send.
    const canSubmit = (hasContent || hasAttachments) && !uploadingAttachments && !isWaitingRunSlot;
    // The run this drawer shows is a real op in its own conversation context, so
    // the composer reads the same op-derived send area as the main composer:
    // while the agent is working the control is Stop, and a typed follow-up
    // queues beside it instead of reading as a fresh send. Without it the drawer
    // offered Send during a running run — no way to stop it, and no sign that the
    // follow-up was queued rather than started.
    const { placeholderVariant, showSendWhileGenerating, showStopButton } =
      useConversationChatInputUiState({ isInputEmpty: !canSubmit });

    const handleContentChange = useCallback(() => {
      const lexicalEditor = editor?.getLexicalEditor?.();
      if (!lexicalEditor) return;
      lexicalEditor.getEditorState().read(() => {
        const text = $getRoot().getTextContent().trim();
        setHasContent(text.length > 0);
      });
      setHasAttachments(getAttachmentFileIdsFromEditor(editor).length > 0);
      setUploadingAttachments(hasIncompleteEditorAttachments(editor));
    }, [editor]);

    const handleAttach = useCallback(
      (files: File[]) => {
        insertFilesIntoEditor(editor, files);
      },
      [editor],
    );

    useEffect(() => {
      if (!composerExpanded) setEditorReady(false);
    }, [composerExpanded]);

    useEffect(() => {
      if (
        !pendingFiles?.length ||
        !composerExpanded ||
        !editorReady ||
        !editor?.getLexicalEditor?.()
      ) {
        return;
      }
      insertFilesIntoEditor(editor, pendingFiles);
      onPendingFilesConsumed?.();
    }, [composerExpanded, editor, editorReady, onPendingFilesConsumed, pendingFiles]);

    const handleFeedbackEditorInit = useCallback(
      (instance: any) => {
        const pending = pendingRestoreRef.current;
        if (pending) {
          pendingRestoreRef.current = null;
          if (pending.editorData) {
            instance.setJSONState?.(pending.editorData);
          } else if (pending.markdown) {
            instance.setDocument?.('markdown', pending.markdown);
          }
          handleContentChange();
        }
        setEditorReady(true);
        handleEditorInit(instance);
      },
      [handleContentChange, handleEditorInit],
    );

    const handleQueueCancelRestored = useCallback(
      (restored: RestoredInput | undefined) => {
        if (composerExpanded) {
          handleContentChange();
        } else if (restored?.editorData || restored?.markdown) {
          pendingRestoreRef.current = restored;
          expand();
        }
      },
      [composerExpanded, expand, handleContentChange],
    );

    const handleSubmit = useCallback(async () => {
      if (submitting || isWaitingRunSlot || hasIncompleteEditorAttachments(editor)) return;
      const editorData = editor?.getDocument?.('json') as Record<string, any> | undefined;
      const markdown = String(editor?.getDocument?.('markdown') ?? '').trim();
      const hasFiles = getAttachmentFileIdsFromEditor(editor).length > 0;
      if (!markdown && !hasFiles) return;

      const activeSelections = contextSelections?.length ? contextSelections : undefined;

      // Clear the editor synchronously BEFORE await so the input feels
      // responsive — sendMessage's optimistic-update pipeline keeps a copy
      // of the captured markdown / editorData for rendering. Keep the
      // ChatInput expanded after send: once the user has opened the reply
      // composer, treat it as the new resting state for this drawer session.
      editor?.cleanDocument?.();
      setHasContent(false);
      setHasAttachments(false);

      setSubmitting(true);
      try {
        // sendMessage is bound to this drawer's ConversationProvider context
        // (agentId + topicId + isolatedTopic), so the message continues this
        // topic's conversation. Files attached inline in the editor travel as
        // part of editorData / markdown — no separate files array needed.
        // Force the gateway runtime so the follow-up runs on the same
        // server-side path as the original `runTask` that spawned this topic,
        // regardless of the user's global local/cloud preference.
        // Release external contextSelections only via `onMessageAccepted` so a
        // preflight failure that restores the editor snapshot keeps the picks.
        await sendMessage({
          ...(activeSelections
            ? {
                contextSelections: activeSelections,
                ...(onContextSelectionsConsumed
                  ? { onMessageAccepted: onContextSelectionsConsumed }
                  : {}),
              }
            : {}),
          editorData,
          forceRuntime: 'gateway',
          message: markdown,
        });
      } finally {
        setSubmitting(false);
      }
    }, [
      contextSelections,
      editor,
      isWaitingRunSlot,
      onContextSelectionsConsumed,
      sendMessage,
      submitting,
    ]);

    if (!canUseResource)
      return (
        <>
          <RunSlotQueueActivity readOnly seamless />
          <OpStatusTray seamless />
        </>
      );

    // Surface the live running-op status flush above the reply affordance (seamless
    // inline row that renders nothing when idle), so the user can watch the agent
    // work without expanding the composer.
    if (!composerExpanded) {
      return (
        <Flexbox gap={8}>
          <RunSlotQueueActivity seamless editor={null} onRestored={handleQueueCancelRestored} />
          <OpStatusTray seamless />
          <Button block icon={MessageCirclePlus} variant={'secondary'} onClick={expand}>
            {t('taskDetail.sendFollowUp')}
          </Button>
        </Flexbox>
      );
    }

    const hasAttachedTray = hasQueuedMessages || isWaitingRunSlot;

    return (
      <Flexbox gap={hasAttachedTray ? 0 : 8}>
        {hasAttachedTray ? (
          // Same stack as the main composer: the queue and status trays ride
          // flush on the input as attached cards, inset from its edges.
          <Flexbox paddingInline={12}>
            {hasQueuedMessages && <QueueTray />}
            <OpStatusTray topAttached={hasQueuedMessages} />
            <RunSlotQueueActivity
              editor={editor}
              topAttached={hasQueuedMessages}
              onRestored={handleQueueCancelRestored}
            />
          </Flexbox>
        ) : (
          <>
            <RunSlotQueueActivity seamless editor={editor} onRestored={handleQueueCancelRestored} />
            <OpStatusTray seamless />
          </>
        )}
        {contextSelections && contextSelections.length > 0 && (
          <div {...stylex.props(selectionStyles.bar)} data-testid="feedback-context-selections">
            {contextSelections.map((item) => {
              const isElement = item.source === 'element';
              const label = item.title || item.preview || item.id;
              const tooltip = isElement ? (
                <div>
                  {item.element.thumbnailUrl && (
                    <img
                      alt={item.element.selector || item.element.tag}
                      {...stylex.props(selectionStyles.thumbnail)}
                      src={item.element.thumbnailUrl}
                    />
                  )}
                  <div {...stylex.props(selectionStyles.selector)}>
                    {item.element.selector || `<${item.element.tag}>`}
                  </div>
                  {(item.element.pageTitle || item.element.url) && (
                    <div {...stylex.props(selectionStyles.url)}>
                      {item.element.pageTitle || item.element.url}
                    </div>
                  )}
                </div>
              ) : (
                item.preview || item.content
              );
              return (
                <span
                  key={item.id}
                  onMouseEnter={() => onHoverContextSelection?.(item.id)}
                  onMouseLeave={() => onHoverContextSelection?.(null)}
                >
                  <Tag
                    closable={Boolean(onRemoveContextSelection)}
                    icon={isElement ? <SquareDashedMousePointer size="1em" /> : undefined}
                    size={'small'}
                    onClose={() => onRemoveContextSelection?.(item.id)}
                  >
                    <Tooltip title={tooltip}>
                      <span>
                        {isElement && (
                          <span {...stylex.props(selectionStyles.tagBadge)}>
                            {`<${item.element.tag}>`}
                          </span>
                        )}{' '}
                        <span {...stylex.props(selectionStyles.name)}>{label}</span>
                      </span>
                    </Tooltip>
                  </Tag>
                </span>
              );
            })}
          </div>
        )}
        <ChatInput
          maxHeight={240}
          minHeight={64}
          footer={
            <ChatInputActionBar
              style={{ paddingInline: 8 }}
              left={
                <Flexbox horizontal align={'center'} gap={2}>
                  {!disableCollapse && !hasQueuedMessages && (
                    <Button
                      icon={ChevronDownIcon}
                      size={'small'}
                      variant={'ghost'}
                      onClick={collapse}
                    >
                      {t('taskDetail.collapseReply')}
                    </Button>
                  )}
                  <AttachmentUploadButton onFiles={handleAttach} />
                  {extraLeftActions}
                </Flexbox>
              }
              right={
                showSendWhileGenerating ? (
                  // Stop keeps the running state on screen and Send joins it, so a
                  // typed follow-up is queued on click — the same pairing the main
                  // composer uses. Replacing Stop with Send read as "the run has
                  // finished" and made a queued follow-up look like a fresh run.
                  <Flexbox horizontal align={'center'} gap={8}>
                    <SendButton
                      generating
                      shape={'round'}
                      title={t('stop', { ns: 'common' })}
                      onStop={stopGenerating}
                    />
                    <SendButton
                      disabled={!canSubmit}
                      shape={'round'}
                      title={t('taskDetail.replyInThread')}
                      type={'primary'}
                      onClick={handleSubmit}
                    />
                  </Flexbox>
                ) : (
                  <SendButton
                    disabled={!canSubmit && !submitting}
                    generating={showStopButton}
                    loading={submitting}
                    shape={'round'}
                    // `onClick` stays off while generating: the editor's Stop
                    // branch fires `onStop` AND `onClick`, so a handler here would
                    // send the message the click was meant to cancel.
                    type={'primary'}
                    title={
                      showStopButton ? t('stop', { ns: 'common' }) : t('taskDetail.replyInThread')
                    }
                    onClick={showStopButton ? undefined : handleSubmit}
                    onStop={stopGenerating}
                  />
                )
              }
            />
          }
        >
          <EditorCanvas
            editor={editor}
            floatingToolbar={false}
            // Same copy switch as the main composer while the run is in flight —
            // what is being typed is a follow-up to the working run, not a fresh
            // reply into an idle thread.
            style={{ paddingBlock: 0 }}
            variant={'chat'}
            placeholder={
              placeholderVariant === 'followUp'
                ? t('followUpPlaceholder')
                : t('taskDetail.replyPlaceholder')
            }
            onContentChange={handleContentChange}
            onInit={handleFeedbackEditorInit}
            onPressEnter={({ event }) => {
              if (shouldSendOnEnter(event)) {
                handleSubmit();
                return true;
              }
            }}
          />
        </ChatInput>
      </Flexbox>
    );
  },
);

FeedbackInput.displayName = 'FeedbackInput';

export default FeedbackInput;
