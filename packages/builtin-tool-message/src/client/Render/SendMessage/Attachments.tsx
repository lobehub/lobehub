'use client';

import { ICON_DISPLAY_SIZE } from '@lobechat/const/iconSize';
import { Flexbox, MaterialFileTypeIcon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { SendAttachmentFailure } from '../../../types';
import {
  attachmentHref,
  attachmentName,
  type AttachmentRow,
  fileTypeLabel,
  imageThumbnailSrc,
} from './utils';

const styles = stylex.create({
  card: {
    alignItems: 'center',
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 8,
    borderStyle: 'solid',
    borderWidth: 1,
    color: cssVar.colorText,
    display: 'flex',
    gap: 10,
    maxWidth: '100%',
    paddingBlock: 8,
    paddingInline: 10,
    textDecoration: 'none',
    width: 260,
  },
  cardFailed: { borderColor: cssVar.colorErrorBorder },
  cardText: { display: 'flex', flexDirection: 'column', minWidth: 0 },
  hoverable: {
    borderColor: { ':hover': cssVar.colorBorder, 'default': cssVar.colorBorderSecondary },
    cursor: 'pointer',
  },
  icon: { display: 'inline-flex', flexShrink: 0 },
  meta: { color: cssVar.colorTextTertiary, fontSize: 12, lineHeight: '18px' },
  metaFailed: { color: cssVar.colorError },
  name: {
    fontSize: 13,
    lineHeight: '20px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  thumbnail: {
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 8,
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'block',
    height: 96,
    maxWidth: 200,
    minWidth: 64,
    objectFit: 'cover',
  },
});

const REASON_KEY = {
  'over-budget-no-link': 'builtins.lobe-message.send.reason.overBudget',
  'source-unavailable': 'builtins.lobe-message.send.reason.sourceUnavailable',
  'upload-failed': 'builtins.lobe-message.send.reason.uploadFailed',
} as const satisfies Record<SendAttachmentFailure['reason'], string>;

/** Wraps a tile in a new-tab link when there is somewhere to go. */
const MaybeLink = ({
  children,
  href,
  title,
  ...rest
}: {
  children: ReactNode;
  className?: string;
  href?: string;
  style?: object;
  title?: string;
}) =>
  href ? (
    <a href={href} rel={'noreferrer'} target={'_blank'} title={title} {...rest}>
      {children}
    </a>
  ) : (
    <div title={title} {...rest}>
      {children}
    </div>
  );

/** A delivered image, shown the way the recipient sees it: as the picture. */
const ImageTile = memo<{ row: AttachmentRow; src: string }>(({ row, src }) => {
  const name = attachmentName(row.attachment);
  return (
    <MaybeLink href={attachmentHref(row.attachment)} title={name}>
      <img alt={name ?? ''} loading={'lazy'} src={src} {...stylex.props(styles.thumbnail)} />
    </MaybeLink>
  );
});

ImageTile.displayName = 'MessageImageTile';

/** A file, or an image that never arrived: icon, name, and type or failure reason. */
const FileCard = memo<{ row: AttachmentRow }>(({ row: { attachment, failure } }) => {
  const { t } = useTranslation('plugin');

  const name = attachmentName(attachment) ?? attachment.type;
  // A file that never arrived is not something to open from here — the link
  // would suggest the recipient has it.
  const href = failure ? undefined : attachmentHref(attachment);
  // An unknown reason (a newer server) still reads as a plain "not delivered".
  const reason: string | undefined = failure
    ? t(REASON_KEY[failure.reason] ?? 'builtins.lobe-message.send.notDelivered')
    : undefined;
  const meta = reason ?? fileTypeLabel(attachment);

  return (
    <MaybeLink
      href={href}
      title={failure?.detail ? `${reason}: ${failure.detail}` : name}
      {...stylex.props(styles.card, failure && styles.cardFailed, !!href && styles.hoverable)}
    >
      <span {...stylex.props(styles.icon)}>
        <MaterialFileTypeIcon
          filename={name}
          size={ICON_DISPLAY_SIZE.sm}
          type={'file'}
          variant={'raw'}
        />
      </span>
      <span {...stylex.props(styles.cardText)}>
        <span {...stylex.props(styles.name)}>{name}</span>
        {meta && <span {...stylex.props(styles.meta, failure && styles.metaFailed)}>{meta}</span>}
      </span>
    </MaybeLink>
  );
});

FileCard.displayName = 'MessageFileCard';

/**
 * Attachments as an IM client shows them under a message: delivered images as
 * thumbnails, everything else (and any image that failed) as file cards.
 */
const Attachments = memo<{ rows: AttachmentRow[] }>(({ rows }) => {
  const images: { row: AttachmentRow; src: string }[] = [];
  const files: AttachmentRow[] = [];
  for (const row of rows) {
    const src = row.failure ? undefined : imageThumbnailSrc(row.attachment);
    if (src) images.push({ row, src });
    else files.push(row);
  }

  return (
    <Flexbox gap={8}>
      {images.length > 0 && (
        <Flexbox horizontal gap={8} wrap={'wrap'}>
          {images.map((image, index) => (
            <ImageTile key={index} {...image} />
          ))}
        </Flexbox>
      )}
      {files.length > 0 && (
        <Flexbox horizontal gap={8} wrap={'wrap'}>
          {files.map((row, index) => (
            <FileCard key={index} row={row} />
          ))}
        </Flexbox>
      )}
    </Flexbox>
  );
});

Attachments.displayName = 'MessageAttachments';

export default Attachments;
