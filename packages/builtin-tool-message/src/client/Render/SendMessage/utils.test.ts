import { describe, expect, it } from 'vitest';

import type { SendMessageAttachment } from '../../../types';
import {
  attachmentHref,
  attachmentName,
  fileTypeLabel,
  imageThumbnailSrc,
  pairAttachmentFailures,
  shortenId,
} from './utils';

const pdf: SendMessageAttachment = {
  fetchUrl: 'https://app.lobehub.com/f/file_pdf',
  name: 'report.pdf',
  type: 'file',
};
const zip: SendMessageAttachment = {
  fetchUrl: 'https://app.lobehub.com/f/file_zip',
  name: 'shots.zip',
  type: 'file',
};
const jpg: SendMessageAttachment = {
  fetchUrl: 'https://app.lobehub.com/f/file_jpg',
  name: 'summary.jpg',
  type: 'image',
};

describe('pairAttachmentFailures', () => {
  it('marks only the attachment the failure names', () => {
    const rows = pairAttachmentFailures(
      [jpg, pdf, zip],
      [{ name: 'shots.zip', reason: 'over-budget-no-link', type: 'file' }],
    );

    expect(rows.map((r) => r.failure?.reason)).toEqual([
      undefined,
      undefined,
      'over-budget-no-link',
    ]);
  });

  it('marks one row per failure when two files share a name', () => {
    const rows = pairAttachmentFailures(
      [pdf, { ...pdf }],
      [{ name: 'report.pdf', reason: 'upload-failed', type: 'file' }],
    );

    expect(rows.filter((r) => r.failure)).toHaveLength(1);
  });

  it('does not match a same-named attachment of another type', () => {
    const rows = pairAttachmentFailures(
      [{ ...jpg, name: 'a' }],
      [{ name: 'a', reason: 'upload-failed', type: 'file' }],
    );

    expect(rows[0].failure).toBeUndefined();
  });

  it('gives an unnamed failure the first unmatched attachment of its type', () => {
    const rows = pairAttachmentFailures(
      [pdf, zip],
      [
        { reason: 'source-unavailable', type: 'file' },
        { name: 'report.pdf', reason: 'upload-failed', type: 'file' },
      ],
    );

    expect(rows.map((r) => r.failure?.reason)).toEqual(['upload-failed', 'source-unavailable']);
  });

  it('returns no rows without attachments', () => {
    expect(pairAttachmentFailures(undefined, undefined)).toEqual([]);
  });
});

describe('attachmentName', () => {
  it('prefers the given name', () => {
    expect(attachmentName(pdf)).toBe('report.pdf');
  });

  it('falls back to the decoded last URL segment', () => {
    expect(
      attachmentName({ fetchUrl: 'https://x.com/files/%E6%8A%A5%E5%91%8A.pdf', type: 'file' }),
    ).toBe('报告.pdf');
  });

  it('is undefined for data-only attachments', () => {
    expect(attachmentName({ data: 'AAAA', type: 'file' })).toBeUndefined();
  });
});

describe('attachmentHref', () => {
  it('links http(s) URLs', () => {
    expect(attachmentHref(pdf)).toBe(pdf.fetchUrl);
  });

  it('does not link other schemes', () => {
    expect(attachmentHref({ fetchUrl: 'javascript:alert(1)', type: 'file' })).toBeUndefined();
    expect(attachmentHref({ fetchUrl: 'not a url', type: 'file' })).toBeUndefined();
  });
});

describe('imageThumbnailSrc', () => {
  it('uses the URL for images', () => {
    expect(imageThumbnailSrc(jpg)).toBe(jpg.fetchUrl);
  });

  it('builds a data URI from inline bytes', () => {
    expect(imageThumbnailSrc({ data: 'AAAA', mimeType: 'image/jpeg', type: 'image' })).toBe(
      'data:image/jpeg;base64,AAAA',
    );
  });

  it('has no thumbnail for non-images', () => {
    expect(imageThumbnailSrc(pdf)).toBeUndefined();
  });
});

describe('shortenId', () => {
  it('keeps both ends of a long id', () => {
    expect(shortenId('oc_c07a6f73d01cba1b0bfd18c53b251871')).toBe('oc_c07a6…1871');
  });

  it('leaves short ids alone', () => {
    expect(shortenId('C0123456')).toBe('C0123456');
  });
});

describe('fileTypeLabel', () => {
  it('uses the extension when the name has one', () => {
    expect(fileTypeLabel(pdf)).toBe('PDF');
    expect(fileTypeLabel({ name: 'a.docx', type: 'file' })).toBe('DOCX');
  });

  it('falls back to a known MIME type', () => {
    expect(fileTypeLabel({ data: 'AAAA', mimeType: 'application/zip', type: 'file' })).toBe('ZIP');
  });

  it('does not guess', () => {
    expect(fileTypeLabel({ data: 'AAAA', mimeType: 'application/x-foo', type: 'file' })).toBe(
      undefined,
    );
  });
});
