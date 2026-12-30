import { Flexbox } from '@lobehub/ui';
import { memo, useMemo } from 'react';

import CollapsibleContent from '@/components/CollapsibleContent';
import MarkdownMessage from '@/features/Conversation/Markdown';
import { StartTopicConversationContext } from '@/features/LocalFile';
import { cleanSpeakerTag } from '@/store/chat/utils/cleanSpeakerTag';
import { parseChannelPrompt } from '@/store/chat/utils/parseChannelPrompt';
import { splitReferencedMessage } from '@/store/chat/utils/parseReferencedMessage';
import { type UIChatMessage } from '@/types/index';

import { useStartTopicConversation } from '../../../hooks/useStartTopicConversation';
import { readCardAction } from '../cardAction';
import { hasRenderableEditorData } from '../editorData';
import { useMarkdown } from '../useMarkdown';
import AudioFileListViewer from './AudioFileListViewer';
import CardActionContent from './CardActionContent';
import ChannelPromptContent from './ChannelPromptContent';
import FileListViewer from './FileListViewer';
import ImageFileListViewer from './ImageFileListViewer';
import PageSelections from './PageSelections';
import RichTextMessage from './RichTextMessage';
import VideoFileListViewer from './VideoFileListViewer';

const UserMessageContent = memo<UIChatMessage>(
  ({ id, content, editorData, imageList, videoList, audioList, fileList, metadata }) => {
    const markdownProps = useMarkdown(id);
    const startTopicConversation = useStartTopicConversation();
    const selections = useMemo(() => {
      const contextSelections = metadata?.contextSelections?.filter(
        (selection) => selection.source !== 'message' && selection.source !== 'flowStep',
      );
      return contextSelections?.length ? contextSelections : metadata?.pageSelections;
    }, [metadata?.contextSelections, metadata?.pageSelections]);
    // IM-bot inbound rows carry prompt markup ahead of the user's text: a
    // `<speaker/>` tag (dropped; the sender is shown in the bubble header) and
    // an optional `<referenced_message>` block (shown as the reply line above the bubble).
    const displayContent = useMemo(
      () => (content ? splitReferencedMessage(cleanSpeakerTag(content)).body : content),
      [content],
    );

    // A Channel run's prompt shows as the request it answers, its context folded away.
    const channelPrompt = useMemo(() => parseChannelPrompt(content), [content]);
    const cardAction = useMemo(() => readCardAction(content), [content]);

    const hasEditorData = hasRenderableEditorData(editorData);

    const textBody = channelPrompt ? (
      <ChannelPromptContent markdownProps={markdownProps} prompt={channelPrompt} />
    ) : cardAction ? (
      <CardActionContent action={cardAction} content={content} markdownProps={markdownProps} />
    ) : hasEditorData ? (
      // Rich-text folder chips render headlessly, so they receive the
      // conversation through context rather than props.
      <StartTopicConversationContext value={startTopicConversation}>
        <RichTextMessage editorState={editorData} />
      </StartTopicConversationContext>
    ) : (
      displayContent && <MarkdownMessage {...markdownProps}>{displayContent}</MarkdownMessage>
    );

    return (
      <Flexbox gap={8} id={id}>
        {selections && selections.length > 0 && <PageSelections selections={selections} />}
        {/* A Channel prompt clamps its own request, leaving its context fold out of the clamp. */}
        {channelPrompt ? textBody : textBody && <CollapsibleContent>{textBody}</CollapsibleContent>}
        {imageList && imageList?.length > 0 && (
          <ImageFileListViewer items={imageList} messageId={id} />
        )}
        {videoList && videoList?.length > 0 && <VideoFileListViewer items={videoList} />}
        {audioList && audioList?.length > 0 && (
          <AudioFileListViewer items={audioList} messageId={id} />
        )}
        {fileList && fileList?.length > 0 && <FileListViewer items={fileList} />}
      </Flexbox>
    );
  },
);

export default UserMessageContent;
