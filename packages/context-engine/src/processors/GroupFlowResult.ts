import type { GroupFlowStepStamp } from '@lobechat/types';

import { BaseProcessor } from '../base/BaseProcessor';
import type { Message, PipelineContext, ProcessorOptions } from '../types';

const describeResult = (message: Message): string | undefined => {
  const stamp = message.pluginState?.flow as Partial<GroupFlowStepStamp> | undefined;
  const index = stamp?.steps?.findIndex((step) => step.id === stamp.stepId) ?? -1;
  const step = stamp?.steps?.[index];
  // Confirm and leader steps carry their own directions.
  if (step?.type !== 'agents' || stamp?.only) return;

  const place = `Step ${index + 1} of ${stamp!.steps!.length}, "${step.title}".`;
  return index === stamp!.steps!.length - 1
    ? `[${place} It is the last step.]`
    : `[${place} Nothing after it has run on this result yet, so do not report on a later step. Call runFlowStep for what comes next.]`;
};

/**
 * A step done by one member comes back as the bare text they wrote. Without its
 * place in the flow the leader takes a draft for the outcome of the whole run and
 * reports a review nobody did.
 *
 * Runs after the flatten steps, which hoist grouped tool results to `role: 'tool'`,
 * and leaves the stored message, which the user reads, as it is.
 */
export class GroupFlowResultProcessor extends BaseProcessor {
  readonly name = 'GroupFlowResultProcessor';

  constructor(options: ProcessorOptions = {}) {
    super(options);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    const processed = this.cloneContext(context);
    processed.messages = processed.messages.map((message) => {
      if (message.role !== 'tool' || typeof message.content !== 'string' || !message.content.trim())
        return message;
      const place = describeResult(message);
      return place ? { ...message, content: `${message.content}\n\n${place}` } : message;
    });
    return this.markAsExecuted(processed);
  }
}
