import { describe, expect, it } from 'vitest';

import { isSlidesExtension, mimeTypeMap, resolveFileIcon } from './config';

describe('FileIcon config', () => {
  it.each(['ppt', 'pptx', 'PPT', 'PPTX'])('recognizes %s as a slide extension', (ext) => {
    expect(isSlidesExtension(ext)).toBe(true);
  });

  it.each(['pdf', 'docx', 'xlsx', '', undefined])(
    'does not treat %s as a slide extension',
    (ext) => {
      expect(isSlidesExtension(ext)).toBe(false);
    },
  );

  it.each(['deck.pptx', 'legacy.ppt', 'Q4-Review.PPTX'])(
    'resolves %s to the dedicated slides icon',
    (fileName) => {
      expect(resolveFileIcon(fileName)).toEqual({ kind: 'slides' });
    },
  );

  it('resolves non-slide office files to their colored file-type badge', () => {
    expect(resolveFileIcon('appendix.pdf')).toEqual({
      color: mimeTypeMap.pdf,
      filetype: 'PDF',
      kind: 'badge',
    });
    expect(resolveFileIcon('notes.DOCX')).toEqual({
      color: mimeTypeMap.docx,
      filetype: 'DOCX',
      kind: 'badge',
    });
  });

  it.each(['', 'README', 'pptx', 'file.constructor', 'script.ts'])(
    'falls back to the material file icon for %s',
    (fileName) => {
      expect(resolveFileIcon(fileName)).toEqual({ kind: 'material' });
    },
  );
});
