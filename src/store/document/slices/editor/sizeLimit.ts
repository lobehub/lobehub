import { DOCUMENT_SIZE_LIMIT_EXCEEDED, type DocumentSizeLimitErrorData } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import i18next, { t } from 'i18next';

import { formatDocumentBytes } from '@/utils/formatDocumentBytes';

/** A save refused by the plan's per-document size limit: the edits are not stored. */
export interface DocumentSizeRefusal {
  /** UTF-8 bytes the body would have had. */
  bodyBytes: number;
  limit: number;
  plan?: string;
}

/** Reads a per-document size limit refusal from a save error. */
export const getSizeLimitRefusal = (error: unknown): DocumentSizeRefusal | undefined => {
  const data = (error as { data?: { errorData?: Partial<DocumentSizeLimitErrorData> } })?.data
    ?.errorData;
  if (
    data?.code !== DOCUMENT_SIZE_LIMIT_EXCEEDED ||
    typeof data.limit !== 'number' ||
    typeof data.bodyBytes !== 'number'
  )
    return;

  return { bodyBytes: data.bodyBytes, limit: data.limit, plan: data.plan };
};

/**
 * Tells the user why a save they asked for (Cmd+S, a save button) did nothing.
 * Autosaves stay quiet and rely on the editor's banner, which may be scrolled
 * out of view when the user saves by hand.
 */
export const notifySizeLimitRefused = ({ bodyBytes, limit }: DocumentSizeRefusal) => {
  toast.error(
    t('pageEditor.sizeLimit.blocked.refusedTitle', {
      limit: formatDocumentBytes(limit, i18next.language),
      ns: 'file',
      size: formatDocumentBytes(bodyBytes, i18next.language),
    }),
  );
};
