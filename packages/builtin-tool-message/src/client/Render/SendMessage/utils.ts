import type { SendAttachmentFailure, SendMessageAttachment } from '../../../types';

export interface AttachmentRow {
  attachment: SendMessageAttachment;
  failure?: SendAttachmentFailure;
}

/**
 * Pair each requested attachment with the failure the server reported for it,
 * so the card can mark exactly the files that never reached the recipient.
 *
 * Failures carry the attachment's `name` and `type` but no index, so match on
 * both and consume each failure once — two files with the same name still get
 * one mark each instead of both lighting up for a single failure. A failure
 * without a name falls back to the first unmatched attachment of its type.
 */
export const pairAttachmentFailures = (
  attachments: SendMessageAttachment[] = [],
  failures: SendAttachmentFailure[] = [],
): AttachmentRow[] => {
  const rows: AttachmentRow[] = attachments.map((attachment) => ({ attachment }));
  const remaining = [...failures];

  const claim = (match: (row: AttachmentRow, failure: SendAttachmentFailure) => boolean) => {
    for (let i = remaining.length - 1; i >= 0; i--) {
      const failure = remaining[i];
      const row = rows.find((r) => !r.failure && match(r, failure));
      if (!row) continue;
      row.failure = failure;
      remaining.splice(i, 1);
    }
  };

  // Named failures first, so an unnamed one cannot steal a row a named one owns.
  claim(
    (row, failure) =>
      !!failure.name &&
      row.attachment.name === failure.name &&
      row.attachment.type === failure.type,
  );
  claim((row, failure) => !failure.name && row.attachment.type === failure.type);

  return rows;
};

/** Display name for an attachment: its own name, else the last URL segment. */
export const attachmentName = (attachment: SendMessageAttachment): string | undefined => {
  if (attachment.name) return attachment.name;
  if (!attachment.fetchUrl) return undefined;
  try {
    const segment = new URL(attachment.fetchUrl).pathname.replace(/\/+$/, '').split('/').pop();
    return segment ? decodeURIComponent(segment) : undefined;
  } catch {
    return undefined;
  }
};

/** Only http(s) URLs become links; anything else (data-only, odd schemes) stays plain text. */
export const attachmentHref = (attachment: SendMessageAttachment): string | undefined => {
  const url = attachment.fetchUrl;
  if (!url) return undefined;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
};

/** Thumbnail source for an image attachment: its URL, or its inline bytes. */
export const imageThumbnailSrc = (attachment: SendMessageAttachment): string | undefined => {
  if (attachment.type !== 'image') return undefined;
  const href = attachmentHref(attachment);
  if (href) return href;
  if (attachment.data)
    return `data:${attachment.mimeType || 'image/png'};base64,${attachment.data}`;
  return undefined;
};

/**
 * Platform ids like `oc_c07a6f73d01cba1b0bfd18c53b251871` carry no meaning for
 * a reader beyond "which conversation" — keep both ends so two ids can still be
 * told apart, and leave the full id in the tooltip.
 */
export const shortenId = (id: string, head = 8, tail = 4): string =>
  id.length <= head + tail + 1 ? id : `${id.slice(0, head)}…${id.slice(-tail)}`;

const MIME_LABELS: Record<string, string> = {
  'application/msword': 'DOC',
  'application/pdf': 'PDF',
  'application/vnd.ms-excel': 'XLS',
  'application/vnd.ms-powerpoint': 'PPT',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PPTX',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'XLSX',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'application/zip': 'ZIP',
};

/**
 * Short type label under a file card's name ("PDF", "DOCX"): the extension when
 * the name has one, else a known MIME type. Undefined rather than a guess.
 */
export const fileTypeLabel = (attachment: SendMessageAttachment): string | undefined => {
  const name = attachmentName(attachment);
  const ext = name?.match(/\.([\da-z]{1,8})$/i)?.[1];
  if (ext) return ext.toUpperCase();
  return attachment.mimeType ? MIME_LABELS[attachment.mimeType] : undefined;
};
