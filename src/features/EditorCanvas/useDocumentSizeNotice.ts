import { useTranslation } from 'react-i18next';

import { useBusinessDocumentSizeLimit } from '@/business/client/hooks/useBusinessDocumentSizeLimit';
import { useDocumentStore } from '@/store/document';
import { editorSelectors } from '@/store/document/slices/editor';
import { formatDocumentBytes } from '@/utils/formatDocumentBytes';

import { resolveSizeNotice } from './sizeNotice';

/**
 * The open page's size notice, with its sizes and plan ready to show. Reads
 * only what the server reported; see {@link resolveSizeNotice}.
 */
export const useDocumentSizeNotice = (documentId: string | undefined) => {
  const { i18n, t } = useTranslation('subscription');
  const size = useDocumentStore((s) =>
    documentId ? editorSelectors.size(documentId)(s) : undefined,
  );
  const refusal = useDocumentStore((s) =>
    documentId ? editorSelectors.sizeLimitError(documentId)(s) : undefined,
  );
  const { action, plan: businessPlan } = useBusinessDocumentSizeLimit();

  const notice = resolveSizeNotice({ refusal, size });
  if (!notice) return;

  const plan = notice.plan ?? businessPlan;
  const format = (bytes: number) => formatDocumentBytes(bytes, i18n.language);
  return {
    action,
    notice,
    planLabel: plan ? t(`plans.plan.${plan}.title`, { defaultValue: plan }) : undefined,
    values: {
      limit: format(notice.limit),
      percent: notice.percent,
      remaining: format(notice.remaining),
      size: format(notice.bodyBytes),
    },
  };
};
