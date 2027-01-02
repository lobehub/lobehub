import type { TaskDetailActivity } from '@lobechat/types';
import { useEditor } from '@lobehub/editor/react';
import { LexicalRenderer } from '@lobehub/editor/renderer';
import {
  ActionIcon,
  Block,
  Button,
  confirmModal,
  cssVar,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
  Markdown,
  Text,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { MessageCircle, MoreHorizontal, Pencil, Trash } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';
import { ICON_SIZE } from '@/const/iconSize';
import { AttachmentUploadButton } from '@/features/AttachmentInput';
import { mentionPlainClassName } from '@/features/ChatInput/InputEditor/mentionStyle';
import { richTextImageRenderers } from '@/features/Conversation/Messages/User/components/richTextImageRenderers';
import { EditorCanvas } from '@/features/EditorCanvas';
import { seedAttachments } from '@/features/EditorCanvas/attachmentRegistry';
import {
  getAttachmentFileIdsFromEditor,
  hasIncompleteEditorAttachments,
  insertFilesIntoEditor,
} from '@/features/EditorCanvas/editorAttachments';
import { LinearFileCard } from '@/features/EditorCanvas/LinearFilePlugin';
import { useWorkspaceCommentMentionOption } from '@/features/Portal/TopicComments/useWorkspaceCommentMentionOption';
import { useActivityTime } from '@/hooks/useActivityTime';
import { useTaskStore } from '@/store/task';
import { isOptimisticActivityId } from '@/store/task/slices/detail/optimisticActivity';
import { sx } from '@/styles/sx';

import { commentCardMarker } from '../shared/markers.stylex';
import { styles } from '../shared/style';
import ActivityAuthorProfile from './ActivityAuthorProfile';
import { commentMarkdownProps } from './commentMarkdown';
import { resolveMarkdownSnapshotContent } from './commentRenderSource';

// Keep saved comments visually consistent with the editor: render FileNodes
// as the Linear-style card on its own row instead of the default inline pill.
const FILE_WRAPPER_STYLE = { marginBlock: 8 };
const rendererOverrides = {
  ...richTextImageRenderers,
  file: (node: Record<string, any>) => (
    <div style={FILE_WRAPPER_STYLE}>
      <LinearFileCard node={node as Parameters<typeof LinearFileCard>[0]['node']} />
    </div>
  ),
};

interface CommentCardProps {
  activity: TaskDetailActivity;
}

const CommentCard = memo<CommentCardProps>(({ activity }) => {
  const { t } = useTranslation('chat');
  const deleteComment = useTaskStore((s) => s.deleteComment);
  const updateComment = useTaskStore((s) => s.updateComment);

  const [isEditing, setIsEditing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const editor = useEditor();
  const mentionOption = useWorkspaceCommentMentionOption();

  const { text: relTime, title: relTimeTitle } = useActivityTime(activity.time);
  const content = activity.content || t('taskDetail.activities.fallback.comment');
  const commentId = activity.id;

  const editorData = useMemo(
    () => ({
      content: activity.content ?? '',
      editorData: activity.editorData,
    }),
    [activity.content, activity.editorData],
  );
  const snapshotMarkdown = useMemo(
    () =>
      resolveMarkdownSnapshotContent({
        content: activity.content,
        editorData: activity.editorData,
      }),
    [activity.content, activity.editorData],
  );
  const renderSnapshot = Boolean(activity.editorData) && snapshotMarkdown === undefined;

  useEffect(() => {
    if (activity.files && activity.files.length > 0) {
      seedAttachments(
        activity.files.map((f) => ({ downloadUrl: f.downloadUrl, id: f.id, url: f.url })),
      );
    }
  }, [activity.files]);

  const handleEdit = useCallback(() => {
    setUploadingAttachments(false);
    setIsEditing(true);
  }, []);

  const handleEditorChange = useCallback(() => {
    setUploadingAttachments(hasIncompleteEditorAttachments(editor));
  }, [editor]);

  const handleCancel = useCallback(() => {
    setIsEditing(false);
  }, []);

  const handleAttach = useCallback(
    (files: File[]) => {
      insertFilesIntoEditor(editor, files);
    },
    [editor],
  );

  const handleSave = useCallback(async () => {
    // A still-uploading image would be saved as its local `blob:` preview URL.
    if (!commentId || submitting || hasIncompleteEditorAttachments(editor)) return;
    const next = String(editor?.getDocument?.('markdown') ?? '').trim();
    const json = editor?.getDocument?.('json') as unknown;
    const hasFiles = getAttachmentFileIdsFromEditor(editor).length > 0;
    if (!next && !hasFiles) return;
    setSubmitting(true);
    try {
      await updateComment(commentId, next, { editorData: json });
      setIsEditing(false);
    } finally {
      setSubmitting(false);
    }
  }, [commentId, editor, submitting, updateComment]);

  const handleDelete = useCallback(() => {
    if (!commentId) return;
    confirmModal({
      content: t('taskDetail.comment.deleteConfirm.content'),
      okButtonProps: { danger: true },
      okText: t('taskDetail.comment.deleteConfirm.ok'),
      onOk: () => deleteComment(commentId),
      title: t('taskDetail.comment.deleteConfirm.title'),
    });
  }, [commentId, deleteComment, t]);

  const menuItems = useMemo<DropdownItem[]>(
    () => [
      {
        icon: <Icon icon={Pencil} />,
        key: 'edit',
        label: t('taskDetail.comment.edit'),
        onClick: handleEdit,
      },
      {
        danger: true,
        icon: <Icon icon={Trash} />,
        key: 'delete',
        label: t('taskDetail.comment.delete'),
        onClick: handleDelete,
      },
    ],
    [t, handleEdit, handleDelete],
  );

  return (
    <Block
      gap={8}
      paddingBlock={10}
      paddingInline={12}
      variant={'outlined'}
      {...sx(styles.commentCard, commentCardMarker, { borderRadius: cssVar.borderRadiusLG })}
    >
      <Flexbox horizontal align={'center'} gap={8}>
        {activity.author?.avatar ? (
          <ActivityAuthorProfile author={activity.author}>
            <Avatar avatar={activity.author.avatar} size={24} />
          </ActivityAuthorProfile>
        ) : (
          <div {...stylex.props(styles.activityAvatar)}>
            <MessageCircle size={ICON_SIZE.xs} />
          </div>
        )}
        <Text weight={500}>
          <ActivityAuthorProfile author={activity.author}>
            {activity.author?.name || t('taskDetail.activities.fallback.comment')}
          </ActivityAuthorProfile>
        </Text>
        {relTime && (
          <Text fontSize={12} title={relTimeTitle} type={'secondary'}>
            {relTime}
          </Text>
        )}
      </Flexbox>

      {isEditing && (
        <>
          <div className={mentionPlainClassName}>
            <EditorCanvas
              editor={editor}
              editorData={editorData}
              entityId={commentId}
              floatingToolbar={false}
              mentionOption={mentionOption}
              style={{ paddingBottom: 4 }}
              variant={'chat'}
              onContentChange={handleEditorChange}
            />
          </div>
          <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
            <AttachmentUploadButton onFiles={handleAttach} />
            <Flexbox horizontal gap={8}>
              <Button disabled={submitting} size={'small'} onClick={handleCancel}>
                {t('taskDetail.comment.cancel')}
              </Button>
              <Button
                disabled={uploadingAttachments}
                loading={submitting}
                size={'small'}
                variant={'primary'}
                onClick={handleSave}
              >
                {t('taskDetail.comment.save')}
              </Button>
            </Flexbox>
          </Flexbox>
        </>
      )}
      {!isEditing && renderSnapshot && (
        <LexicalRenderer
          className={mentionPlainClassName}
          overrides={rendererOverrides}
          value={activity.editorData as Parameters<typeof LexicalRenderer>[0]['value']}
          variant={'chat'}
        />
      )}
      {!isEditing && !renderSnapshot && (
        <Markdown fontSize={14} variant={'chat'} {...commentMarkdownProps}>
          {snapshotMarkdown ?? content}
        </Markdown>
      )}

      {!isEditing && commentId && !isOptimisticActivityId(commentId) && (
        <div {...stylex.props(styles.commentActions)}>
          <DropdownMenu items={menuItems}>
            <ActionIcon
              aria-label={t('taskDetail.comment.edit')}
              icon={MoreHorizontal}
              size={'small'}
            />
          </DropdownMenu>
        </div>
      )}
    </Block>
  );
});

export default CommentCard;
