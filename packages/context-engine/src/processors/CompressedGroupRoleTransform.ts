import debug from 'debug';

import { BaseProcessor } from '../base/BaseProcessor';
import type { Message, PipelineContext, ProcessorOptions } from '../types';
import { formatCompressionResources } from '../utils/compressionResources';

declare module '../types' {
  interface PipelineContextMetadataOverrides {
    compressedGroupRoleTransformProcessed?: number;
  }
}

const log = debug('context-engine:processor:CompressedGroupRoleTransformProcessor');

/**
 * Tells the model how to treat the summary. Without it, a model reading a user
 * message full of past-tense notes tends to answer it ("Thanks for the summary"),
 * recap it to the user, cite it ("according to the earlier notes…"), or treat its
 * open items as a fresh request. Like memory, the snapshot should be invisible in
 * replies: the model continues as if it remembered the conversation. Static text,
 * so the prompt prefix stays cacheable.
 */
export const COMPRESSED_HISTORY_PREAMBLE =
  'The earlier part of this conversation was compressed to save context. Below is a snapshot of its state, written by the system, not a new message from the user. Treat it as your own memory of that history: continue from where it left off, keep following the constraints it records, and do not redo work it marks as done. Never mention the snapshot, the compression or any missing history to the user, and do not acknowledge, quote or recap it; speak as someone who simply remembers the conversation. Messages after it are the conversation as it happened; the latest user message is the current request.';

/** The model-facing form of a compression group: framing, summary, then resources. */
export const renderCompressedHistory = (summary: string, metadata?: Message['metadata']) => {
  const resources = formatCompressionResources(metadata?.resources);

  return [
    '<compressed_history_summary>',
    COMPRESSED_HISTORY_PREAMBLE,
    '',
    '<summary>',
    summary,
    '</summary>',
    ...(resources ? ['', resources] : []),
    '</compressed_history_summary>',
  ].join('\n');
};

/**
 * Compressed Group Role Transform Processor
 *
 * Transforms messages with role='compressedGroup' to role='user' before
 * sending to the model. The 'compressedGroup' role is used for UI rendering
 * to display compressed/summarized conversation history, but models don't
 * understand this role.
 *
 * The summary is wrapped with framing that marks it as a snapshot of earlier
 * history rather than a new instruction, followed by the files, URLs and skills
 * the compressed tool calls used (`metadata.resources`). Those stay out of the
 * summary text, which the user sees.
 *
 * Flow:
 * 1. DB stores compression groups with role='compressedGroup'
 * 2. conversation-flow passes them through for UI rendering
 * 3. This processor transforms to role='user' with wrapped content before model API call
 *
 * @example
 * ```typescript
 * const processor = new CompressedGroupRoleTransformProcessor();
 * const result = await processor.process(context);
 * // All compressedGroup messages are now user messages with wrapped content
 * ```
 */
export class CompressedGroupRoleTransformProcessor extends BaseProcessor {
  readonly name = 'CompressedGroupRoleTransformProcessor';

  constructor(options: ProcessorOptions = {}) {
    super(options);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    const clonedContext = this.cloneContext(context);

    let processedCount = 0;

    clonedContext.messages = clonedContext.messages.map((msg: Message) => {
      if (msg.role === 'compressedGroup') {
        processedCount++;
        log(`Transforming compressedGroup message to user role`);

        const wrappedContent = msg.content
          ? renderCompressedHistory(String(msg.content), msg.metadata)
          : '';

        return {
          ...msg,
          content: wrappedContent,
          role: 'user',
        };
      }

      return msg;
    });

    // Update metadata
    clonedContext.metadata.compressedGroupRoleTransformProcessed = processedCount;

    log(`Compressed group role transform completed: ${processedCount} messages processed`);

    return this.markAsExecuted(clonedContext);
  }
}
