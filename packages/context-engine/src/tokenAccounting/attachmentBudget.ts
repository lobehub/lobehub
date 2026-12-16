import {
  FILE_PREVIEW_CHARS,
  isOversizedFileContent,
  previewLongFileContent,
} from '@lobechat/prompts';
import { estimateTextTokens } from '@lobechat/token-estimator';
import type { UIChatMessage } from '@lobechat/types';

import { countContextTokens, DEFAULT_DRIFT_MULTIPLIER } from './index';
import type { ContextTokenAccounting } from './types';

export interface PlanAttachmentPreviewsParams {
  /** Drift multiplier forwarded to {@link countContextTokens}. */
  driftMultiplier?: number;
  messages: UIChatMessage[];
  /**
   * Drift-adjusted token limit the request should stay under — the compression
   * threshold. Attachments are previewed once the full request exceeds it.
   */
  threshold: number;
  /** Tool definitions sent with the request. */
  tools?: unknown[];
}

export interface AttachmentPreviewPlan {
  /** Accounting of the request with {@link previewFileIds} sent as previews. */
  accounting: ContextTokenAccounting;
  /** Files whose text is sent as a preview the model can page through with `readAttachment`. */
  previewFileIds: Set<string>;
}

/** Files whose text would be inlined in full and that a preview would shorten. */
const collectPreviewCandidates = (messages: UIChatMessage[]): Set<string> => {
  const candidates = new Set<string>();

  for (const msg of messages) {
    if (msg.role !== 'user' || !msg.fileList?.length) continue;

    for (const file of msg.fileList) {
      const content = file.content || '';
      // Already a preview, or too short for a preview to save anything.
      if (content.length <= FILE_PREVIEW_CHARS) continue;
      if (isOversizedFileContent(content.length, file.originalCharCount)) continue;

      const preview = previewLongFileContent(content, { fileId: file.id, forcePreview: true });
      if (estimateTextTokens(content) > estimateTextTokens(preview.body)) candidates.add(file.id);
    }
  }

  return candidates;
};

/**
 * Decide which attachments to send as previews so attachment text alone never
 * pushes a request over the compression threshold.
 *
 * Attachment text is re-sent on every turn, and compression only keeps a
 * summary of older messages, so letting attachments trigger compression loses
 * their content. When everything fits, nothing is previewed. Once it does not,
 * every attachment is sent as a preview plus file id for `readAttachment`.
 * Compression then only fires when the conversation itself (with every
 * attachment previewed) exceeds the threshold.
 *
 * The decision is all-or-nothing on purpose. Fitting attachments into the room
 * left on each step flipped one more (older) file to a preview whenever the
 * conversation grew, rewriting that message and busting the provider prompt
 * cache from it onwards on step after step. Previewing all of them at once
 * changes each file's rendering at most once, at the step that crosses the
 * threshold; the conversation only grows after that, so it stays previewed.
 */
export const planAttachmentPreviews = ({
  driftMultiplier = DEFAULT_DRIFT_MULTIPLIER,
  messages,
  threshold,
  tools,
}: PlanAttachmentPreviewsParams): AttachmentPreviewPlan => {
  const count = (previewFileIds?: Set<string>) =>
    countContextTokens({ messages, options: { driftMultiplier, previewFileIds }, tools });

  const full = count();
  if (full.adjustedTotal <= threshold) return { accounting: full, previewFileIds: new Set() };

  const previewFileIds = collectPreviewCandidates(messages);
  if (previewFileIds.size === 0) return { accounting: full, previewFileIds };

  return { accounting: count(previewFileIds), previewFileIds };
};
