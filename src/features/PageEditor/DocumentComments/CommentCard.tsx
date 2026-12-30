import type { DocumentCommentItem } from '@lobechat/types';
import { ChatInput, ChatInputActionBar, useEditor } from '@lobehub/editor/react';
import {
  ActionIcon,
  Avatar,
  Button,
  confirmModal,
  Flexbox,
  Markdown,
  Text,
  toast,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight, MessageCircle, Pencil, Trash } from 'lucide-react';
import type { ReactNode } from 'react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useFetchWorkspaceMembers } from '@/business/client/hooks/useFetchWorkspaceMembers';
import { ICON_SIZE } from '@/const/iconSize';
import { AttachmentMenu } from '@/features/AttachmentInput';
import RichTextMessage from '@/features/Conversation/Messages/User/components/RichTextMessage';
import { TypoBar } from '@/features/EditorCanvas';
import {
  getEditorAttachmentStateFromJson,
  insertExistingAttachmentsIntoEditor,
  insertFilesIntoEditor,
} from '@/features/EditorCanvas/editorAttachments';
import MemberProfilePopup from '@/features/MemberProfileCard/MemberProfilePopup';
import { useActivityTime } from '@/hooks/useActivityTime';
import { useEnterToSend } from '@/hooks/useEnterToSend';
import { useLocalStorageState } from '@/hooks/useLocalStorageState';
import { documentCommentService } from '@/services/documentComment';

import AnchorQuote from './anchor/AnchorQuote';
import { useCommentAnchors } from './anchor/context';
import DocumentCommentEditor, {
  type DocumentCommentEditorRef,
  type DocumentCommentEditorValue,
} from './DocumentCommentEditor';
import type { DocumentCommentUpdateHandler } from './optimistic';
import { isOptimisticDocumentComment } from './optimistic';
import { COMMENT_INPUT_MAX_HEIGHT, fallback, HIGHLIGHTED_CLASS_NAMES, styles } from './styles';

interface CommentCardProps {
  /** More action icons, after reply, edit and delete. */
  actions?: ReactNode;
  comment: DocumentCommentItem;
  /** Narrow-column layout for a card in the gutter: no avatar gutter, tighter spacing. */
  compact?: boolean;
  /** Whether a focus also scrolls the card into view. Defaults to true; a pick in the body passes false. */
  focusScroll?: boolean;
  /** Set when a deep link targets this comment; each new token highlights (and by default scrolls) again. */
  focusToken?: number;
  onMutated: () => void | Promise<void>;
  onReply?: () => void;
  onUpdate: DocumentCommentUpdateHandler;
  replying?: boolean;
  /** Whether the quoted run heads the card. False where the card points at the run itself. */
  showQuote?: boolean;
  /**
   * Who a reply answers when it carries no explicit target — the thread's
   * root author. A flat (compact) list has no indentation to imply it, so
   * the card names the target itself.
   */
  threadAuthor?: DocumentCommentItem['author'];
  variant?: 'reply' | 'root';
}

const hasDocumentCommentEditorData = (editorData: DocumentCommentItem['editorData']) =>
  Boolean(
    editorData &&
    typeof editorData === 'object' &&
    !Array.isArray(editorData) &&
    Object.keys(editorData).length > 0,
  );

/** A comment body: the chat scale at any card width, rich or Markdown-only. */
export const CommentContent = memo<Pick<DocumentCommentItem, 'content' | 'editorData'>>(
  ({ content, editorData }) => (
    <div className={fallback.commentContent}>
      {hasDocumentCommentEditorData(editorData) ? (
        <RichTextMessage editorState={editorData} />
      ) : (
        <Markdown fontSize={14} variant={'chat'}>
          {content}
        </Markdown>
      )}
    </div>
  ),
);

CommentContent.displayName = 'DocumentCommentContent';

const CommentCard = memo<CommentCardProps>(
  ({
    actions,
    comment,
    compact = false,
    focusScroll = true,
    focusToken,
    onMutated,
    onReply,
    onUpdate,
    replying,
    showQuote = true,
    threadAuthor,
    variant = 'root',
  }) => {
    const { t } = useTranslation('file');
    // Hovering the author shows their member card; the directory request is
    // shared by every card in the thread.
    useFetchWorkspaceMembers({ enabled: !!comment.authorUserId });
    const cardRef = useRef<HTMLDivElement>(null);
    const { text: time, title: timeTitle } = useActivityTime(comment.createdAt);
    const shouldSendOnEnter = useEnterToSend();
    const [editing, setEditing] = useState(false);
    const [content, setContent] = useState(comment.content);
    const [editorData, setEditorData] = useState(comment.editorData);
    const editEditor = useEditor();
    const editorRef = useRef<DocumentCommentEditorRef>(null);
    const editInputRef = useRef<HTMLDivElement>(null);
    const [showTypoBar, setShowTypoBar] = useLocalStorageState(
      'document-comment:show-formatting-toolbar',
      false,
    );
    const [mutating, setMutating] = useState(false);
    const { locateInBody, orphanedRootIds, setHoveredRootId } = useCommentAnchors();
    const anchor = comment.selectionAnchor;
    const anchorOrphaned = Boolean(anchor) && orphanedRootIds.has(comment.id);
    const deleted = Boolean(comment.deletedAt);
    const optimistic = isOptimisticDocumentComment(comment);
    const authorName =
      comment.author.fullName ||
      comment.author.username ||
      t('pageEditor.comments.author.deactivated');
    const replyTarget =
      comment.replyTo?.author ?? (compact && variant === 'reply' ? threadAuthor : undefined);
    const replyToName =
      replyTarget?.fullName ||
      replyTarget?.username ||
      (replyTarget ? t('pageEditor.comments.author.deactivated') : null);
    const edited = new Date(comment.updatedAt).getTime() > new Date(comment.createdAt).getTime();

    useEffect(() => {
      const node = cardRef.current;
      if (focusToken === undefined || !node) return;
      if (focusScroll) {
        // Honor reduced motion: jump instead of gliding; the steady highlight itself stays.
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        node.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      }
      // Panel cards are placed level with their run instead of being tinted.
      if (compact) return;
      node.classList.add(...HIGHLIGHTED_CLASS_NAMES);
      const timer = setTimeout(() => node.classList.remove(...HIGHLIGHTED_CLASS_NAMES), 2400);
      return () => {
        clearTimeout(timer);
        node.classList.remove(...HIGHLIGHTED_CLASS_NAMES);
      };
    }, [compact, focusScroll, focusToken]);

    const handleUpdate = useCallback(async () => {
      const editorValue: DocumentCommentEditorValue = editorRef.current?.getValue() ?? {
        content,
        editorData,
      };
      const nextContent = editorValue.content.trim();
      const attachmentState = getEditorAttachmentStateFromJson(editorValue.editorData);
      if (
        attachmentState.hasIncompleteAttachments ||
        (!nextContent && !attachmentState.hasCompletedAttachments) ||
        mutating
      )
        return;
      setContent(nextContent);
      setEditorData(editorValue.editorData);
      setMutating(true);
      setEditing(false);
      try {
        await onUpdate(comment, { content: nextContent, editorData: editorValue.editorData });
      } catch {
        setEditing(true);
        toast.error(t('pageEditor.comments.updateFailed'));
      } finally {
        setMutating(false);
      }
    }, [comment, content, editorData, mutating, onUpdate, t]);

    const handleDelete = useCallback(() => {
      confirmModal({
        content: t('pageEditor.comments.deleteConfirm.content'),
        okButtonProps: { danger: true },
        okText: t('pageEditor.comments.delete'),
        onOk: async () => {
          setMutating(true);
          try {
            await documentCommentService.delete(comment.id);
            await onMutated();
          } catch {
            toast.error(t('pageEditor.comments.deleteFailed'));
            throw new Error('Failed to delete document comment');
          } finally {
            setMutating(false);
          }
        },
        title: t('pageEditor.comments.deleteConfirm.title'),
      });
    }, [comment.id, onMutated, t]);

    const handleEdit = useCallback(() => {
      setContent(comment.content);
      setEditorData(comment.editorData);
      setEditing(true);
    }, [comment.content, comment.editorData]);

    const handleAttach = useCallback(
      (files: File[]) => {
        insertFilesIntoEditor(editEditor, files);
      },
      [editEditor],
    );
    const attachmentState = getEditorAttachmentStateFromJson(editorData);

    return (
      <Flexbox
        data-document-comment-id={comment.id}
        ref={cardRef}
        className={
          stylex.props(
            styles.card,
            variant === 'reply' && styles.replyCard,
            compact && styles.cardCompact,
          ).className
        }
        onMouseEnter={anchor && !anchorOrphaned ? () => setHoveredRootId(comment.id) : undefined}
        onMouseLeave={
          anchor && !anchorOrphaned
            ? () => setHoveredRootId((current) => (current === comment.id ? null : current))
            : undefined
        }
      >
        {/* In the gutter the quote heads the card: it is what the card is about. */}
        {anchor && compact && showQuote && (
          <AnchorQuote
            anchor={anchor}
            orphaned={anchorOrphaned}
            xstyle={styles.cardAnchorCompact}
            onLocate={() => locateInBody(comment.id)}
          />
        )}
        <Flexbox
          horizontal
          align={compact ? 'flex-start' : 'center'}
          className={stylex.props(styles.header, compact && styles.headerCompact).className}
          gap={compact ? 8 : 8}
        >
          <MemberProfilePopup userId={comment.authorUserId}>
            <Avatar
              avatar={comment.author.avatar || authorName}
              size={compact ? 28 : variant === 'reply' ? 28 : 32}
            />
          </MemberProfilePopup>
          {compact ? (
            // Name over time, the way a card in a narrow column reads best.
            <Flexbox gap={2} style={{ minWidth: 0 }}>
              <Flexbox horizontal align={'center'} gap={6} style={{ fontSize: 13, minWidth: 0 }}>
                <MemberProfilePopup userId={comment.authorUserId}>
                  <Text ellipsis fontSize={13} weight={600}>
                    {authorName}
                  </Text>
                </MemberProfilePopup>
                {replyToName && (
                  <>
                    <ChevronRight
                      aria-hidden
                      {...stylex.props(styles.replyTargetIcon)}
                      size="1em"
                    />
                    <Text ellipsis fontSize={13} weight={600}>
                      {replyToName}
                    </Text>
                  </>
                )}
              </Flexbox>
              {time && (
                <Text
                  className={stylex.props(styles.meta).className}
                  fontSize={12}
                  title={timeTitle}
                >
                  {time}
                  {edited && !deleted ? ` · ${t('pageEditor.comments.edited')}` : ''}
                  {comment.author.status === 'former'
                    ? ` · ${t('pageEditor.comments.author.former')}`
                    : ''}
                </Text>
              )}
            </Flexbox>
          ) : (
            <MemberProfilePopup userId={comment.authorUserId}>
              <Text fontSize={14} weight={600}>
                {authorName}
              </Text>
            </MemberProfilePopup>
          )}
          {!compact && replyToName && (
            <>
              <ChevronRight
                aria-hidden
                {...stylex.props(styles.replyTargetIcon)}
                size={ICON_SIZE.sm}
              />
              <Text fontSize={14} weight={600}>
                {replyToName}
              </Text>
            </>
          )}
          {!compact && comment.author.status === 'former' && (
            <Text className={stylex.props(styles.meta).className} fontSize={12}>
              {t('pageEditor.comments.author.former')}
            </Text>
          )}
          {!compact && time && (
            <Text className={stylex.props(styles.meta).className} fontSize={14} title={timeTitle}>
              {time}
            </Text>
          )}
          {!compact && edited && !deleted && (
            <Text className={stylex.props(styles.meta).className} fontSize={12}>
              {t('pageEditor.comments.edited')}
            </Text>
          )}
        </Flexbox>

        {anchor && !compact && (
          <AnchorQuote
            anchor={anchor}
            orphaned={anchorOrphaned}
            xstyle={styles.cardAnchor}
            onLocate={() => locateInBody(comment.id)}
          />
        )}

        <div
          {...stylex.props(
            styles.body,
            variant === 'reply' && styles.replyBody,
            compact && styles.bodyCompact,
          )}
        >
          {deleted ? (
            <Text className={stylex.props(styles.deleted).className}>
              {t('pageEditor.comments.deleted')}
            </Text>
          ) : editing ? (
            <ChatInput
              className={stylex.props(styles.editComposer).className}
              header={showTypoBar ? <TypoBar editor={editEditor} /> : undefined}
              maxHeight={COMMENT_INPUT_MAX_HEIGHT}
              minHeight={64}
              resize={false}
              slashMenuRef={editInputRef}
              footer={
                <ChatInputActionBar
                  style={{ paddingBlock: 4, paddingInline: 8 }}
                  left={
                    <AttachmentMenu
                      disabled={mutating}
                      formatEnabled={showTypoBar}
                      onFiles={handleAttach}
                      onFormatEnabledChange={setShowTypoBar}
                      onLibraryFiles={(attachments) =>
                        insertExistingAttachmentsIntoEditor(editEditor, attachments)
                      }
                    />
                  }
                  right={
                    <Flexbox horizontal gap={8}>
                      <Button disabled={mutating} size={'small'} onClick={() => setEditing(false)}>
                        {t('pageEditor.comments.cancel')}
                      </Button>
                      <Button
                        loading={mutating}
                        size={'small'}
                        variant={'primary'}
                        disabled={
                          attachmentState.hasIncompleteAttachments ||
                          (!content.trim() && !attachmentState.hasCompletedAttachments)
                        }
                        onClick={handleUpdate}
                      >
                        {t('pageEditor.comments.save')}
                      </Button>
                    </Flexbox>
                  }
                />
              }
              onBodyClick={() => editEditor.focus()}
            >
              <DocumentCommentEditor
                autoFocus
                compact
                disabled={mutating}
                editor={editEditor}
                entityId={comment.id}
                getPopupContainer={() => editInputRef.current}
                initialContent={content}
                initialEditorData={editorData}
                placeholder={t('pageEditor.comments.placeholder')}
                ref={editorRef}
                onChange={({ content: nextContent, editorData: nextEditorData }) => {
                  setContent(nextContent);
                  setEditorData(nextEditorData);
                }}
                onPressEnter={(event) => {
                  // Same interaction as the composer: Enter saves (per the
                  // global send preference), Shift+Enter inserts a newline.
                  if (!shouldSendOnEnter(event)) return;
                  void handleUpdate();
                  return true;
                }}
              />
            </ChatInput>
          ) : (
            <CommentContent content={comment.content} editorData={comment.editorData} />
          )}
        </div>

        {!optimistic &&
          !editing &&
          (onReply || comment.canEdit || comment.canDelete || actions) && (
            <Flexbox
              horizontal
              gap={4}
              className={
                stylex.props(
                  styles.actions,
                  variant === 'reply' && styles.replyCardActions,
                  compact && styles.actionsCompact,
                ).className
              }
            >
              {onReply && (
                <ActionIcon
                  aria-label={t('pageEditor.comments.replyAction')}
                  aria-pressed={replying}
                  disabled={mutating}
                  icon={MessageCircle}
                  size={'small'}
                  title={t('pageEditor.comments.replyAction')}
                  onClick={onReply}
                />
              )}
              {comment.canEdit && (
                <ActionIcon
                  aria-label={t('pageEditor.comments.edit')}
                  disabled={mutating}
                  icon={Pencil}
                  size={'small'}
                  title={t('pageEditor.comments.edit')}
                  onClick={handleEdit}
                />
              )}
              {comment.canDelete && (
                <ActionIcon
                  aria-label={t('pageEditor.comments.delete')}
                  icon={Trash}
                  loading={mutating}
                  size={'small'}
                  title={t('pageEditor.comments.delete')}
                  onClick={handleDelete}
                />
              )}
              {actions}
            </Flexbox>
          )}
      </Flexbox>
    );
  },
);

CommentCard.displayName = 'DocumentCommentCard';

export default CommentCard;
