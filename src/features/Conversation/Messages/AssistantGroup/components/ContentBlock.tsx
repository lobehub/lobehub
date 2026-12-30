import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { memo, useCallback } from 'react';

import AssistantMessageNotice from '@/business/client/components/AssistantMessageNotice';
import SafeBoundary from '@/components/ErrorBoundary';
import { LOADING_FLAT } from '@/const/message';
import ErrorMessageExtra, { useErrorContent } from '@/features/Conversation/Error';
import { useDensity } from '@/styles/density';

import ErrorContent from '../../../ChatItem/components/ErrorContent';
import { dataSelectors, messageStateSelectors, useConversationStore } from '../../../store';
import ImageFileListViewer from '../../components/ImageFileListViewer';
import Reasoning, { hasRenderableReasoning } from '../../components/Reasoning';
import { Tools } from '../Tools';
import { continuesFlowRun } from '../utils/flowSteps';
import { resolveTaskCompletionSource } from '../utils/taskCompletionSource';
import MessageContent from './MessageContent';
import TaskCompletionNotice from './TaskCompletionNotice';
import type { RenderableAssistantContentBlock } from './types';

const LOCATE_HIGHLIGHT = ':is([data-message-locate-highlight])';
const REDUCED_MOTION = '@media (prefers-reduced-motion: reduce)';

const backgroundReset = {
  backgroundAttachment: 'initial',
  backgroundClip: 'initial',
  backgroundImage: 'initial',
  backgroundOrigin: 'initial',
  backgroundPositionX: 'initial',
  backgroundPositionY: 'initial',
  backgroundRepeat: 'initial',
  backgroundSize: 'initial',
} as const;

const locateHighlight = stylex.keyframes({
  '0%, 100%': { ...backgroundReset, backgroundColor: 'transparent' },
  '15%, 55%': { ...backgroundReset, backgroundColor: cssVar.colorPrimaryBg },
});

const styles = stylex.create({
  root: {
    borderRadius: { default: null, [LOCATE_HIGHLIGHT]: cssVar.borderRadius },
    backgroundColor: {
      default: null,
      [REDUCED_MOTION]: { default: null, [LOCATE_HIGHLIGHT]: cssVar.colorPrimaryBg },
    },
    backgroundImage: {
      default: null,
      [REDUCED_MOTION]: { default: null, [LOCATE_HIGHLIGHT]: 'none' },
    },
    animationName: {
      default: null,
      [LOCATE_HIGHLIGHT]: locateHighlight,
      [REDUCED_MOTION]: { default: null, [LOCATE_HIGHLIGHT]: 'none' },
    },
    animationDuration: {
      default: null,
      [LOCATE_HIGHLIGHT]: '1400ms',
      [REDUCED_MOTION]: { default: null, [LOCATE_HIGHLIGHT]: '0s' },
    },
    animationTimingFunction: {
      default: null,
      [LOCATE_HIGHLIGHT]: cssVar.motionEaseOut,
      [REDUCED_MOTION]: { default: null, [LOCATE_HIGHLIGHT]: 'ease' },
    },
  },
});

interface ContentBlockProps extends RenderableAssistantContentBlock {
  assistantId: string;
  disableEditing?: boolean;
  showLatestReasoningLine?: boolean;
}
const ContentBlock = memo<ContentBlockProps>(
  ({
    id,
    tools,
    content,
    imageList,
    reasoning,
    error,
    domId,
    contentOverride,
    assistantId,
    disableEditing,
    disableMarkdownStreaming,
    showLatestReasoningLine,
    hasToolsOverride,
    metadata,
    projectionKey,
    showTaskCompletionNotice,
  }) => {
    const errorContent = useErrorContent(error);
    const { compact } = useDensity();
    const showImageItems = !!imageList && imageList.length > 0;
    const [isReasoning, retryFailedAssistantStep] = useConversationStore((s) => [
      messageStateSelectors.isMessageInReasoning(id)(s),
      s.retryFailedAssistantStep,
    ]);
    // The group's parent user message id — the stable scope key for auto-retry
    // (survives the delete+recreate a retry performs) and the regenerate target.
    const groupParentId = useConversationStore(
      (s) => dataSelectors.getDisplayMessageById(assistantId)(s)?.parentId,
    );
    /** The persisted reason may arrive after the grouped projection without changing its props. */
    const persistedFinishType = useConversationStore(
      (s) => dataSelectors.getDbMessageById(id)(s)?.metadata?.finishType,
    );
    const finishType = metadata?.finishType ?? persistedFinishType;
    // The call that launched the finished task can sit in an earlier step or
    // an earlier steered turn, so look it up across the topic's messages.
    const taskCompletionSource = useConversationStore(
      (s) =>
        showTaskCompletionNotice
          ? resolveTaskCompletionSource({ metadata }, s.dbMessages)
          : undefined,
      isEqual,
    );
    const taskCompletionNotice = taskCompletionSource && (
      <TaskCompletionNotice {...taskCompletionSource} />
    );
    const isFlowContinued = useConversationStore((s) =>
      continuesFlowRun(
        { content, id, tools },
        dataSelectors.getDisplayMessageById(assistantId)(s)?.children,
      ),
    );
    const hasTools = !!tools?.length;
    const showReasoning = hasRenderableReasoning(reasoning) || (!reasoning && isReasoning);
    const hasContent = !!content && content !== LOADING_FLAT;
    const showMessageContent = hasContent || content === LOADING_FLAT || hasTools;

    // The store owns the whole decision (resume a hetero session, continue the
    // group in place, or replace the turn) because only it can guarantee a
    // terminal outcome. Deleting the failed block here and then hoping
    // `continueGeneration` still found something to continue is what silently
    // ate the turn. Routed through the GROUP id — the child block id isn't a
    // top-level displayMessage.
    const handleRegenerate = useCallback(
      () => retryFailedAssistantStep(assistantId, id),
      [assistantId, id, retryFailedAssistantStep],
    );

    const errorBlock = error ? (
      <ErrorContent
        error={errorContent && error ? errorContent : undefined}
        id={id}
        customErrorRender={(alertError) => (
          <ErrorMessageExtra
            data={{ error, id }}
            error={alertError}
            retryScopeId={groupParentId}
            onRegenerate={handleRegenerate}
          />
        )}
        onRegenerate={handleRegenerate}
      />
    ) : null;

    // Nothing was streamed before the turn died: the error stands in for the
    // whole block. Reasoning streamed before the error (e.g. a call stopped at
    // its step deadline while thinking) was seen by the user and stays.
    if (error && (content === LOADING_FLAT || !content) && !hasRenderableReasoning(reasoning)) {
      return taskCompletionNotice ? (
        <Flexbox gap={8}>
          {taskCompletionNotice}
          {errorBlock}
        </Flexbox>
      ) : (
        errorBlock
      );
    }

    if (isFlowContinued && !isReasoning && !errorBlock && !taskCompletionNotice) return null;

    // A freshly created step block can mount before anything about it is
    // renderable — no content/reasoning has streamed yet and the reasoning op
    // hasn't started. Mounting the wrapper anyway would consume a flex `gap`
    // slot in the parent block list, visibly pushing the next sibling (e.g. the
    // message footer) down a beat before the block's content appears.
    if (!showReasoning && !showMessageContent && !showImageItems && !errorBlock && !finishType) {
      return null;
    }

    // Compact tool and reasoning rows sit flush, like rows inside `Tools`, so a
    // step boundary inside a run of rows doesn't open a visible gap. A persisted
    // `finishType` (`tool_use` on every tool step) must not count here: the
    // finish notice only shows for moderation stops, which emit no tool calls.
    const onlyStepRows =
      hasTools && !hasContent && !showImageItems && !errorBlock && !taskCompletionNotice;
    let gap = 8;
    if (compact) gap = onlyStepRows ? 0 : 4;

    return (
      <Flexbox className={stylex.props(styles.root).className} gap={gap} id={domId ?? id}>
        {taskCompletionNotice}

        {showReasoning && (
          <SafeBoundary>
            <Reasoning {...reasoning} id={id} showLatestLine={showLatestReasoningLine} />
          </SafeBoundary>
        )}

        {showMessageContent && (
          <SafeBoundary variant="alert">
            <MessageContent
              contentOverride={contentOverride}
              disableStreaming={disableMarkdownStreaming}
              hasToolsOverride={hasToolsOverride}
              id={id}
            />
          </SafeBoundary>
        )}

        <AssistantMessageNotice finishType={finishType} />

        {showImageItems && (
          <SafeBoundary>
            <ImageFileListViewer items={imageList} />
          </SafeBoundary>
        )}

        {hasTools && (
          <SafeBoundary>
            <Tools
              disableEditing={disableEditing}
              messageId={id}
              toolIds={projectionKey ? tools?.map((tool) => tool.id) : undefined}
            />
          </SafeBoundary>
        )}

        {/* A terminal error (e.g. upstream overload) can land on a turn that
            already streamed content + a successful tool call. Surface it below
            the content instead of silently dropping it. */}
        {errorBlock && <SafeBoundary>{errorBlock}</SafeBoundary>}
      </Flexbox>
    );
  },
);

export default ContentBlock;
