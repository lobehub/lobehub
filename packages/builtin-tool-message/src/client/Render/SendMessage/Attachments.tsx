'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import {
  ToolResultImages,
  ToolResultList,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import { MaterialFileTypeIcon } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SendAttachmentFailure } from '../../../types';
import {
  attachmentHref,
  attachmentName,
  type AttachmentRow,
  fileTypeLabel,
  imageThumbnailSrc,
} from './utils';

const REASON_KEY = {
  'over-budget-no-link': 'builtins.lobe-message.send.reason.overBudget',
  'source-unavailable': 'builtins.lobe-message.send.reason.sourceUnavailable',
  'upload-failed': 'builtins.lobe-message.send.reason.uploadFailed',
} as const satisfies Record<SendAttachmentFailure['reason'], string>;

/** What the recipient sees as a picture. An image that never arrived is listed as a file. */
const deliveredImageSrc = ({ attachment, failure }: AttachmentRow) =>
  failure ? undefined : imageThumbnailSrc(attachment);

/** Files, and anything that never arrived, with the reason. */
export const AttachmentFiles = memo<{ rows: AttachmentRow[] }>(({ rows }) => {
  const { t } = useTranslation('plugin');
  const files = rows.filter((row) => !deliveredImageSrc(row));
  if (files.length === 0) return null;

  return (
    <ToolResultList>
      {files.map(({ attachment, failure }, index) => {
        const name = attachmentName(attachment) ?? attachment.type;
        // A file that never arrived is not something to open from here: the link
        // would suggest the recipient has it.
        const href = failure ? undefined : attachmentHref(attachment);
        // An unknown reason (a newer server) still reads as a plain "not delivered".
        const reason =
          failure && t(REASON_KEY[failure.reason] ?? 'builtins.lobe-message.send.notDelivered');

        return (
          <ToolResultRow
            error={reason && (failure?.detail ? `${reason}: ${failure.detail}` : reason)}
            icon={
              <MaterialFileTypeIcon
                filename={name}
                size={ICON_SIZE.xl}
                type={'file'}
                variant={'raw'}
              />
            }
            key={index}
            linkProps={href ? { href } : undefined}
            meta={fileTypeLabel(attachment)}
            title={name}
          />
        );
      })}
    </ToolResultList>
  );
});

AttachmentFiles.displayName = 'SendMessageAttachmentFiles';

export const AttachmentImages = memo<{ rows: AttachmentRow[] }>(({ rows }) => {
  const { t } = useTranslation('plugin');
  const images = rows.flatMap((row) => {
    const url = deliveredImageSrc(row);
    return url ? [{ alt: attachmentName(row.attachment), url }] : [];
  });
  if (images.length === 0) return null;

  return <ToolResultImages alt={t('builtins.lobe-message.send.image')} images={images} />;
});

AttachmentImages.displayName = 'SendMessageAttachmentImages';
