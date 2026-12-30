import debug from 'debug';

import { BaseProcessor } from '../base/BaseProcessor';
import type { Message, PipelineContext, ProcessorOptions } from '../types';
import { isScreenCapture, trimStaleScreenCapture } from './staleScreenCapture';

declare module '../types' {
  interface PipelineContextMetadataOverrides {
    screenCaptureWindow?: {
      /** Captures that still carry their images after this processor. */
      attachedCaptures: number;
      /** Captures in the history, attached or trimmed. */
      captures: number;
      /** Captures this processor trimmed in this request. */
      trimmedMessages: number;
    };
  }
}

const log = debug('context-engine:processor:ScreenCaptureWindowProcessor');

export interface ScreenCaptureWindowConfig {
  /**
   * Master switch.
   * @default true
   */
  enabled?: boolean;
  /**
   * Newest captures that always keep their images.
   * @default 1
   */
  keepRecentCaptures?: number;
  /**
   * How many captures the cut moves at a time. The newest `keep` to
   * `keep + batch - 1` captures stay attached.
   * @default 2
   */
  trimBatchSize?: number;
}

const getIdentifier = (message: Message) =>
  (message.plugin as { identifier?: string } | undefined)?.identifier;

/**
 * Keeps only the newest Computer Use screen captures attached, in the running
 * turn too. A run takes a full-screen capture every few steps, and without this
 * each one is sent again as image input on every later step.
 * StaleToolResultTrimProcessor trims captures only outside the recent window of
 * a closed turn.
 *
 * The cut moves in batches: with `n` captures, the oldest
 * `floor((n - keep) / batch) * batch` are trimmed. Moving the cut changes the
 * history from the first newly trimmed capture on, so the provider cache must
 * write everything after it again. Moving it by one capture on every step would
 * pay that write on every step. Moving it by `batch` pays it once every `batch`
 * captures, and up to `batch - 1` extra images are sent meanwhile. The cut
 * depends only on the history, and only moves forward as captures are added, so
 * every run of the pipeline on the same history gives the same bytes.
 *
 * Defaults keep 1, batch 2: 1 or 2 captures stay attached. Simulated input
 * cost per step over an 80-step run (token-equivalents; 1532-token image, 300
 * text tokens per step, 8k cached base):
 *
 *   Anthropic (read 0.1×, write 1.25×): no window 10441, keep 2 batch 1 7180,
 *     keep 2 batch 4 5833, keep 1 batch 2 5054, keep 1 batch 1 4985
 *   OpenAI (read 0.5×): no window 42064, keep 2 batch 4 14994, keep 1 batch 2 13336
 *   No cache: keep 2 batch 4 27288, keep 1 batch 2 24398
 *
 * Keep 1 batch 1 is about 1% cheaper still, but keep 1 batch 2 leaves the
 * previous screen attached half the time, so the model can compare the screen
 * before and after an action.
 *
 * A trimmed capture gets the same placeholder as in StaleToolResultTrimProcessor
 * and loses `pluginState.images`, so MessageContentProcessor sends no image for
 * it. Captures that processor already trimmed are counted, so the cut does not
 * move back, and are left as they are.
 *
 * Must run AFTER StaleToolResultTrimProcessor and BEFORE MessageContentProcessor.
 */
export class ScreenCaptureWindowProcessor extends BaseProcessor {
  readonly name = 'ScreenCaptureWindowProcessor';

  private readonly enabled: boolean;
  private readonly keep: number;
  private readonly batch: number;

  constructor(config: ScreenCaptureWindowConfig = {}, options: ProcessorOptions = {}) {
    super(options);
    this.enabled = config.enabled ?? true;
    this.keep = Math.max(0, Math.floor(config.keepRecentCaptures ?? 1));
    this.batch = Math.max(1, Math.floor(config.trimBatchSize ?? 2));
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    if (!this.enabled) return this.markAsExecuted(context);

    const captureIndexes = context.messages.flatMap((message, index) =>
      message.role === 'tool' && isScreenCapture(getIdentifier(message), message) ? [index] : [],
    );
    const captures = captureIndexes.length;
    const cut =
      captures > this.keep ? Math.floor((captures - this.keep) / this.batch) * this.batch : 0;

    const replacements = new Map<number, string>();
    for (const index of captureIndexes.slice(0, cut)) {
      const message = context.messages[index];
      const placeholder = trimStaleScreenCapture(getIdentifier(message), message);
      if (placeholder) replacements.set(index, placeholder);
    }

    const attachedCaptures = captureIndexes.filter((index, ordinal) => {
      if (ordinal < cut) return false;
      const images = (context.messages[index].pluginState as { images?: unknown[] } | undefined)
        ?.images;
      return !!images?.length;
    }).length;

    if (replacements.size === 0) {
      if (captures === 0) return this.markAsExecuted(context);
      const unchanged = this.cloneContext(context);
      unchanged.metadata.screenCaptureWindow = { attachedCaptures, captures, trimmedMessages: 0 };
      return this.markAsExecuted(unchanged);
    }

    const cloned = this.cloneContext(context);
    cloned.messages = cloned.messages.map((message, index) => {
      const content = replacements.get(index);
      if (content === undefined) return message;
      return {
        ...message,
        content,
        pluginState: { ...(message.pluginState as Record<string, unknown>), images: undefined },
      };
    });

    log(
      'Trimmed %d of %d screen capture(s), %d still attached',
      replacements.size,
      captures,
      attachedCaptures,
    );
    cloned.metadata.screenCaptureWindow = {
      attachedCaptures,
      captures,
      trimmedMessages: replacements.size,
    };
    return this.markAsExecuted(cloned);
  }
}
