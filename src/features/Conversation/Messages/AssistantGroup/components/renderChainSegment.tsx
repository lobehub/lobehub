import type { ReactNode } from 'react';

import CouncilList from '../../AgentCouncil/components/CouncilList';
import type { GroupChainView } from './groupChain';
import {
  isEmptyBlock,
  isWorkflowSegmentChromeComplete,
  shouldInlineWorkflowSegment,
  withMarkdownStreamingState,
} from './groupChain';
import GroupItem from './GroupItem';
import { findRevealBlockIndex, type RevealTarget } from './revealTarget';
import type { GroupRenderSegment } from './segments';
import WorkflowCollapse, { type WorkflowExpandLevelDefault } from './WorkflowCollapse';
import WorkflowExpandedList from './WorkflowExpandedList';

export interface ChainSegmentRenderOptions {
  /**
   * Render a multi-tool workflow as its bare step list, without the
   * `WorkflowCollapse` summary row. Set when the segment is the only workflow
   * inside a `ProcessFold`: the fold header already summarizes and toggles the
   * same work, so a nested "N calls" row would only cost the reader another click.
   */
  bareWorkflow?: boolean;
  defaultWorkflowExpandLevel?: WorkflowExpandLevelDefault;
  disableEditing?: boolean;
  enableProcessFold?: boolean;
  messageIndex: number;
  revealTarget?: RevealTarget;
}

/**
 * A segment's key within its whole turn, not within the slice being rendered:
 * folding moves a segment between slices (fold, lifted, final), and a key tied
 * to its place in the slice would remount it. Built like the keys
 * {@link renderChainSegment} gives the segment's own elements, so it does not
 * depend on how the turn is sliced or on any runtime flag.
 */
export const getChainSegmentKey = (view: GroupChainView, segment: GroupRenderSegment): string => {
  const index = view.segments.indexOf(segment);

  if (segment.kind === 'workflow') {
    return segment.blocks[0]?.renderKey ?? `${view.id}.workflow.${index}`;
  }

  return segment.block.renderKey ?? `${view.id}.${segment.block.id}.${index}`;
};

/**
 * Whether a workflow segment renders behind its own "N calls" summary row
 * (`WorkflowCollapse`). Standalone breakouts (e.g. image reads), tool-less
 * segments (e.g. trailing reasoning after a breakout tool), and single-tool
 * segments render inline instead, so they never add a summary row.
 */
export const isCollapsibleWorkflowSegment = (segment: GroupRenderSegment): boolean =>
  segment.kind === 'workflow' &&
  segment.blocks.length > 0 &&
  !segment.standalone &&
  !shouldInlineWorkflowSegment(segment.blocks);

export const renderChainSegment = (
  view: GroupChainView,
  segment: GroupRenderSegment,
  options: ChainSegmentRenderOptions,
): ReactNode => {
  const { contentId, id, isGenerating, lastBlockId, segments } = view;
  const {
    bareWorkflow,
    defaultWorkflowExpandLevel,
    disableEditing,
    enableProcessFold,
    messageIndex,
    revealTarget,
  } = options;
  const index = segments.indexOf(segment);

  if (segment.kind === 'workflow') {
    if (segment.blocks.length === 0) return null;

    if (!isCollapsibleWorkflowSegment(segment)) {
      return segment.blocks.map((block, blockIndex) => {
        const item = withMarkdownStreamingState(block, lastBlockId);
        if (!isGenerating && isEmptyBlock(item)) return null;

        return (
          <GroupItem
            {...item}
            assistantId={id}
            contentId={contentId}
            disableEditing={disableEditing}
            key={item.renderKey ?? `${id}.workflow-inline.${index}.${blockIndex}`}
            messageIndex={messageIndex}
          />
        );
      });
    }

    if (bareWorkflow) {
      const bareBlocks = segment.blocks.map((block) =>
        withMarkdownStreamingState(block, lastBlockId),
      );
      return (
        <WorkflowExpandedList
          assistantId={id}
          blocks={bareBlocks}
          disableEditing={disableEditing}
          key={segment.blocks[0]?.renderKey ?? `${id}.workflow.${index}`}
          revealIndex={findRevealBlockIndex(bareBlocks, revealTarget?.messageId)}
        />
      );
    }

    return (
      <WorkflowCollapse
        assistantMessageId={id}
        blocks={segment.blocks.map((block) => withMarkdownStreamingState(block, lastBlockId))}
        defaultWorkflowExpandLevel={defaultWorkflowExpandLevel}
        disableEditing={disableEditing}
        key={segment.blocks[0]?.renderKey ?? `${id}.workflow.${index}`}
        revealTarget={revealTarget}
        // While the turn's operation is still running, process folding may
        // take over the moment it ends: the segment tree re-parents into
        // ProcessFold, which remounts WorkflowCollapse already collapsed —
        // one non-animated reflow. Letting the collapse also self-animate
        // from semi → collapsed first would shrink the layout twice and make
        // the conversation jitter. Once the op ends without a fold happening
        // (tool-only turn, no final answer), suppression releases and
        // WorkflowCollapse applies its completion level then.
        suppressAutoCollapse={!!enableProcessFold && view.hasActiveOperation}
        workflowChromeComplete={isWorkflowSegmentChromeComplete(view, index, segment.blocks)}
      />
    );
  }

  const item = segment.block;

  // AgentCouncil block: broadcast members rendered as parallel columns inside
  // the supervisor's bubble.
  if (item.council && item.council.length > 0) {
    return (
      <CouncilList
        activeTab={0}
        displayMode={'horizontal'}
        key={item.renderKey ?? `${id}.${item.id}.${index}`}
        members={item.council}
      />
    );
  }

  if (!isGenerating && isEmptyBlock(item)) return null;

  return (
    <GroupItem
      {...withMarkdownStreamingState(item, lastBlockId)}
      assistantId={id}
      contentId={contentId}
      disableEditing={disableEditing}
      key={item.renderKey ?? `${id}.${item.id}.${index}`}
      messageIndex={messageIndex}
    />
  );
};
