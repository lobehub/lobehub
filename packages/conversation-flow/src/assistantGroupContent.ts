import { LOADING_FLAT } from '@lobechat/const';
import type {
  AssistantContentBlock,
  ChatToolPayloadWithResult,
  UIChatMessage,
} from '@lobechat/types';

const ASSISTANT_GROUP_STATUS_TEXT_MAX_LENGTH = 100;
const MARKDOWN_HEADING_MAX_LEVEL = 6;

export type AssistantGroupBlockProjection = 'answer' | 'workflow';

/**
 * A semantic view of an assistant block. `projection` is present only when one
 * persisted block must be rendered twice: its answer content outside the fold
 * and its workflow content inside it.
 */
export interface AssistantGroupSemanticBlock extends AssistantContentBlock {
  projection?: AssistantGroupBlockProjection;
  /** Set when one block's tools are split into several workflow sub-blocks. */
  projectionKey?: string;
}

export interface AssistantGroupAnswerSegment<
  Block extends AssistantContentBlock = AssistantGroupSemanticBlock,
> {
  block: Block;
  kind: 'answer';
}

export interface AssistantGroupWorkflowSegment<
  Block extends AssistantContentBlock = AssistantGroupSemanticBlock,
> {
  blocks: Block[];
  kind: 'workflow';
  /** Rendered on its own between neighbouring workflow runs (e.g. an image result). */
  standalone?: boolean;
}

export type AssistantGroupSegment<
  Block extends AssistantContentBlock = AssistantGroupSemanticBlock,
> = AssistantGroupAnswerSegment<Block> | AssistantGroupWorkflowSegment<Block>;

export interface PartitionAssistantGroupOptions {
  /** Tools whose result should surface between collapsed workflow runs instead of inside one. */
  isBreakoutTool?: (tool: ChatToolPayloadWithResult) => boolean;
  isGenerating: boolean;
  /**
   * Whether all non-intervention tools have settled. Only used while generating
   * to promote a streamed post-tool answer before the operation itself ends.
   */
  toolsPhaseComplete?: boolean;
}

export interface PartitionedAssistantGroup {
  /** Whether a generating post-tool answer was promoted outside the workflow. */
  postToolTailPromoted: boolean;
  segments: AssistantGroupSegment[];
}

export interface SplitAssistantGroupSegments<
  Block extends AssistantContentBlock = AssistantGroupSemanticBlock,
> {
  finalSegments: AssistantGroupSegment<Block>[];
  processSegments: AssistantGroupSegment<Block>[];
}

const normalizeAuthoredContent = (content?: string | null) => {
  if (!content?.trim() || content === LOADING_FLAT) return;
  return content;
};

const hasTools = (block: AssistantContentBlock): boolean => !!block.tools?.length;

const hasSubstantiveContent = (block: AssistantContentBlock): boolean =>
  !!normalizeAuthoredContent(block.content);

const hasReasoningContent = (block: AssistantContentBlock): boolean =>
  !!block.reasoning?.content?.trim() || !!block.reasoning?.contentOmitted;

const isTrailingReasoningCandidate = (block: AssistantContentBlock): boolean =>
  hasReasoningContent(block) && !hasTools(block) && !block.error;

const createProjectedBlock = (
  block: AssistantContentBlock,
  projection: AssistantGroupBlockProjection,
  overrides: Partial<AssistantGroupSemanticBlock>,
): AssistantGroupSemanticBlock => ({
  ...block,
  ...overrides,
  projection,
});

const appendAnswerBlock = (
  segments: AssistantGroupSegment[],
  block: AssistantGroupSemanticBlock,
) => {
  segments.push({ block, kind: 'answer' });
};

const appendWorkflowBlock = (
  segments: AssistantGroupSegment[],
  block: AssistantGroupSemanticBlock,
  standalone = false,
) => {
  const lastSegment = segments.at(-1);

  if (lastSegment?.kind === 'workflow' && !lastSegment.standalone && !standalone) {
    lastSegment.blocks.push(block);
    return;
  }

  segments.push({ blocks: [block], kind: 'workflow', ...(standalone && { standalone }) });
};

const hasImages = (block: AssistantContentBlock): boolean => !!block.imageList?.length;

const appendWorkflowToolRuns = (
  segments: AssistantGroupSegment[],
  block: AssistantGroupSemanticBlock,
  isBreakoutTool: NonNullable<PartitionAssistantGroupOptions['isBreakoutTool']>,
) => {
  const tools = block.tools ?? [];
  if (!tools.some(isBreakoutTool)) {
    appendWorkflowBlock(segments, block, hasImages(block));
    return;
  }

  const runs: { standalone: boolean; tools: ChatToolPayloadWithResult[] }[] = [];
  for (const tool of tools) {
    const last = runs.at(-1);
    if (isBreakoutTool(tool)) runs.push({ standalone: true, tools: [tool] });
    else if (last && !last.standalone) last.tools.push(tool);
    else runs.push({ standalone: false, tools: [tool] });
  }

  runs.forEach((run, index) => {
    const head = index === 0;
    appendWorkflowBlock(
      segments,
      createProjectedBlock(block, 'workflow', {
        content: head ? block.content : '',
        imageList: head ? block.imageList : undefined,
        projectionKey: `${block.id}__${run.tools[0]!.id}`,
        reasoning: head ? block.reasoning : undefined,
        tools: run.tools,
      }),
      run.standalone || (head && hasImages(block)),
    );
  });
};

/**
 * Whether assistant prose reads as a short workflow status rather than answer content.
 * This classification is shared by semantic segmentation and every consumer of its output.
 */
export const isAssistantGroupStatusText = (content?: string | null): boolean => {
  const raw = content?.trim() ?? '';
  if (!raw || raw === LOADING_FLAT) return true;
  if (raw.includes('\n')) return false;

  if (new RegExp(`^#{1,${MARKDOWN_HEADING_MAX_LEVEL}}\\s`).test(raw) || /^[-*]\s+\S/.test(raw))
    return false;

  if (raw.length > ASSISTANT_GROUP_STATUS_TEXT_MAX_LENGTH) return false;

  const sentenceCount = (raw.match(/[。！？]|[.!?](?=\s|$)/g) ?? []).length;
  return sentenceCount <= 1;
};

const appendWorkflowRangeBlock = (
  segments: AssistantGroupSegment[],
  block: AssistantContentBlock,
  collapsesIntoWorkflow: boolean,
  isBreakoutTool: PartitionAssistantGroupOptions['isBreakoutTool'],
) => {
  const appendWorkflowRest = (rest: AssistantGroupSemanticBlock) => {
    if (!collapsesIntoWorkflow) appendWorkflowBlock(segments, rest);
    else appendWorkflowToolRuns(segments, rest, isBreakoutTool ?? (() => false));
  };

  if (block.error) {
    if (hasTools(block)) {
      appendWorkflowBlock(
        segments,
        createProjectedBlock(block, 'workflow', {
          content: '',
          error: undefined,
          imageList: undefined,
          reasoning: undefined,
        }),
      );
      appendAnswerBlock(
        segments,
        createProjectedBlock(block, 'answer', {
          reasoning: undefined,
          tools: undefined,
        }),
      );
      return;
    }

    appendAnswerBlock(segments, block);
    return;
  }

  if (collapsesIntoWorkflow && hasSubstantiveContent(block)) {
    appendAnswerBlock(
      segments,
      createProjectedBlock(block, 'answer', {
        error: undefined,
        tools: undefined,
      }),
    );
    if (hasTools(block)) {
      appendWorkflowRest(
        createProjectedBlock(block, 'workflow', {
          content: '',
          imageList: undefined,
          reasoning: undefined,
        }),
      );
    }
    return;
  }

  appendWorkflowRest(block);
};

const appendPostToolBlocks = (
  segments: AssistantGroupSegment[],
  postBlocks: AssistantContentBlock[],
) => {
  let index = 0;
  while (index < postBlocks.length) {
    const block = postBlocks[index]!;
    if (!isTrailingReasoningCandidate(block)) break;

    appendWorkflowBlock(
      segments,
      createProjectedBlock(block, 'workflow', {
        content: '',
      }),
    );

    if (hasSubstantiveContent(block) || (block.imageList?.length ?? 0) > 0) {
      appendAnswerBlock(
        segments,
        createProjectedBlock(block, 'answer', {
          reasoning: undefined,
        }),
      );
    }

    index += 1;
  }

  for (const block of postBlocks.slice(index)) {
    appendAnswerBlock(segments, block);
  }
};

const getGeneratingAnswerSplitIndex = (
  blocks: AssistantContentBlock[],
  lastToolIndex: number,
  toolsPhaseComplete: boolean,
): number | null => {
  if (!toolsPhaseComplete || lastToolIndex < 0 || lastToolIndex >= blocks.length - 1) return null;

  for (let index = lastToolIndex + 1; index < blocks.length; index += 1) {
    const block = blocks[index]!;
    if (hasTools(block)) return null;
    if (!isAssistantGroupStatusText(block.content)) return index;
  }

  return null;
};

/**
 * Partition assistant blocks into stable semantic segments. The result owns the
 * answer/workflow decision; renderers only decorate the projected blocks with
 * presentation metadata such as DOM ids.
 */
export const partitionAssistantGroupBlocks = (
  blocks: AssistantContentBlock[],
  options: PartitionAssistantGroupOptions,
): PartitionedAssistantGroup => {
  const segments: AssistantGroupSegment[] = [];

  let lastToolIndex = -1;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (hasTools(blocks[index]!)) {
      lastToolIndex = index;
      break;
    }
  }

  if (lastToolIndex === -1) {
    for (const block of blocks) {
      appendAnswerBlock(segments, block);
    }

    return { postToolTailPromoted: false, segments };
  }

  let firstToolIndex = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    if (hasTools(blocks[index]!)) {
      firstToolIndex = index;
      break;
    }
  }

  const totalToolCount = blocks.reduce((sum, block) => sum + (block.tools?.length ?? 0), 0);

  for (const block of blocks.slice(0, firstToolIndex)) {
    appendAnswerBlock(segments, block);
  }

  if (options.isGenerating) {
    const answerSplitIndex = getGeneratingAnswerSplitIndex(
      blocks,
      lastToolIndex,
      !!options.toolsPhaseComplete,
    );
    const workflowEndIndex = answerSplitIndex ?? blocks.length;

    for (const block of blocks.slice(firstToolIndex, workflowEndIndex)) {
      appendWorkflowRangeBlock(segments, block, totalToolCount > 1, options.isBreakoutTool);
    }

    for (const block of blocks.slice(workflowEndIndex)) {
      appendAnswerBlock(segments, block);
    }

    return {
      postToolTailPromoted: answerSplitIndex !== null,
      segments,
    };
  }

  for (const block of blocks.slice(firstToolIndex, lastToolIndex + 1)) {
    appendWorkflowRangeBlock(segments, block, totalToolCount > 1, options.isBreakoutTool);
  }

  appendPostToolBlocks(segments, blocks.slice(lastToolIndex + 1));

  return { postToolTailPromoted: false, segments };
};

/**
 * Split semantic segments into process and final-answer runs. Trailing workflow
 * segments remain process even when they follow the final answer.
 */
const workflowProjectsAnswer = <Block extends AssistantContentBlock>(
  workflow: AssistantGroupWorkflowSegment<Block>,
  answer: AssistantGroupAnswerSegment<Block>,
): boolean =>
  workflow.blocks.length > 0 && workflow.blocks.every((block) => block.id === answer.block.id);

/**
 * Split semantic segments into process and final-answer runs. Trailing workflow
 * segments remain process even when they follow the final answer. A workflow
 * projection of the same block as an answer does not break a final-answer run,
 * so answer text that shared a block with tool calls stays visible outside the fold.
 */
export const splitAssistantGroupFinalAnswer = <Block extends AssistantContentBlock>(
  segments: AssistantGroupSegment<Block>[],
): SplitAssistantGroupSegments<Block> => {
  let lastAnswerIndex = -1;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (segments[index]!.kind === 'answer') {
      lastAnswerIndex = index;
      break;
    }
  }

  if (lastAnswerIndex === -1) {
    return { finalSegments: [], processSegments: segments };
  }

  const finalAnswerIndexes: number[] = [];
  let index = lastAnswerIndex;
  while (index >= 0) {
    const segment = segments[index]!;
    if (segment.kind === 'answer') {
      finalAnswerIndexes.push(index);
      index -= 1;
      continue;
    }

    const previous = index > 0 ? segments[index - 1] : undefined;
    if (
      segment.kind === 'workflow' &&
      previous?.kind === 'answer' &&
      workflowProjectsAnswer(segment, previous) &&
      !isAssistantGroupStatusText(previous.block.content)
    ) {
      // Same-block tool projection of a substantive answer: keep tools in process,
      // keep walking so that answer stays outside the fold.
      index -= 1;
      continue;
    }

    break;
  }

  finalAnswerIndexes.reverse();
  const finalIndexSet = new Set(finalAnswerIndexes);

  return {
    finalSegments: finalAnswerIndexes.map((answerIndex) => segments[answerIndex]!),
    processSegments: segments.filter((_, segmentIndex) => !finalIndexSet.has(segmentIndex)),
  };
};

interface AssistantGroupAuthoredContent {
  answer?: string;
  finalAnswer?: string;
}

const resolveLatestAnswerContent = (segments: AssistantGroupSegment[]): string | undefined => {
  let fallback: string | undefined;

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment?.kind !== 'answer') continue;

    const content = normalizeAuthoredContent(segment.block.content);
    if (!content) continue;
    if (!isAssistantGroupStatusText(content)) return content;
    fallback ??= content;
  }

  return fallback;
};

const isAnswerSegment = (
  segment: AssistantGroupSegment | undefined,
): segment is AssistantGroupAnswerSegment => segment?.kind === 'answer';

/**
 * Pick the authored text that represents a final-answer run.
 *
 * Walk the full segment list backwards and only consider answers that belong to the final run.
 * The latest such answer wins, except for one case: a short status-like tail that follows the
 * same-block tool projection of an earlier substantive answer. That earlier answer was pulled
 * into the final run by splitAssistantGroupFinalAnswer, so it stays the representative text.
 * Two adjacent answer segments (no tool projection between them) keep the latest one, so a short
 * correction after a longer answer is not replaced by the contradicted earlier text.
 */
const resolveFinalRunAnswerContent = (
  segments: AssistantGroupSegment[],
  finalSegments: AssistantGroupSegment[],
): string | undefined => {
  const finalBlocks = new Set(
    finalSegments.filter(isAnswerSegment).map((segment) => segment.block.id),
  );
  let latest: string | undefined;
  let bridgedToolProjection = false;

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];

    if (segment?.kind === 'workflow') {
      const previous = segments[index - 1];
      if (
        latest !== undefined &&
        isAnswerSegment(previous) &&
        workflowProjectsAnswer(segment, previous)
      ) {
        bridgedToolProjection = true;
      }
      continue;
    }

    if (!isAnswerSegment(segment) || !finalBlocks.has(segment.block.id)) continue;

    const content = normalizeAuthoredContent(segment.block.content);
    if (!content) continue;

    if (latest === undefined) {
      if (!isAssistantGroupStatusText(content)) return content;
      latest = content;
      bridgedToolProjection = false;
      continue;
    }

    if (bridgedToolProjection && !isAssistantGroupStatusText(content)) return content;
    bridgedToolProjection = false;
  }

  return latest;
};

const resolveSegmentedAuthoredContent = (
  blocks?: AssistantContentBlock[],
): AssistantGroupAuthoredContent => {
  if (!blocks?.length) return {};

  const { segments } = partitionAssistantGroupBlocks(blocks, { isGenerating: false });
  const { finalSegments } = splitAssistantGroupFinalAnswer(segments);

  return {
    answer: resolveLatestAnswerContent(segments),
    finalAnswer: resolveFinalRunAnswerContent(segments, finalSegments),
  };
};

const resolveLatestAuthoredContent = (blocks?: AssistantContentBlock[]): string | undefined => {
  for (let index = (blocks?.length ?? 0) - 1; index >= 0; index -= 1) {
    const content = normalizeAuthoredContent(blocks?.[index]?.content);
    if (content) return content;
  }
};

/**
 * Resolve the authored text that best represents a parsed assistant group.
 *
 * The main chain uses the same settled semantic segmentation as the renderer.
 * A textless final run (for example, an error-only block) falls back through
 * earlier answer segments before raw block content so workflow narration cannot
 * replace an authored answer in the preview.
 */
export const resolveAssistantGroupFinalContent = (message?: UIChatMessage): string | undefined => {
  const childContent = resolveSegmentedAuthoredContent(message?.children);

  return (
    childContent.finalAnswer ??
    normalizeAuthoredContent(message?.content) ??
    childContent.answer ??
    resolveLatestAuthoredContent(message?.children)
  );
};
