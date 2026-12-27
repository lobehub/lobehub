import { describe, expect, it } from 'vitest';

import { getChunkingLoaderType, isChunkingSupported } from './loaderType';

describe('getChunkingLoaderType', () => {
  it('resolves the loader the chunker dispatches on', () => {
    expect(getChunkingLoaderType('Report.PDF')).toBe('pdf');
    expect(getChunkingLoaderType('slides.pptx')).toBe('ppt');
    expect(getChunkingLoaderType('notes.md')).toBe('markdown');
    expect(getChunkingLoaderType('main.go')).toBe('code');
    expect(getChunkingLoaderType('data.csv')).toBe('csv');
    expect(getChunkingLoaderType('Report.XLSX')).toBe('excel');
    expect(getChunkingLoaderType('report.final.DOC')).toBe('doc');
    expect(getChunkingLoaderType('report.final.DOCX')).toBe('docx');
  });

  it.each(['reportpdf', 'export.signedcsv', 'slidespptx', 'draftdocx', 'markdown', '.pdf'])(
    'does not infer a loader from a filename fragment in %s',
    (name) => {
      expect(isChunkingSupported({ fileType: 'application/octet-stream', name })).toBe(false);
    },
  );

  it('returns undefined for formats without a chunking loader', () => {
    expect(getChunkingLoaderType('floor-plan.dwg')).toBeUndefined();
    expect(getChunkingLoaderType('photo.png')).toBeUndefined();
    expect(getChunkingLoaderType('legacy.xls')).toBeUndefined();
    expect(getChunkingLoaderType('no-extension')).toBeUndefined();
  });
});

describe('isChunkingSupported', () => {
  // https://github.com/lobehub/lobehub/issues/19620
  it('rejects unknown extensions even when the MIME type is generic or empty', () => {
    expect(isChunkingSupported({ fileType: 'application/octet-stream', name: 'a.dwg' })).toBe(
      false,
    );
    expect(isChunkingSupported({ fileType: '', name: 'a.dwg' })).toBe(false);
  });

  it('follows the parser registry rather than the MIME prefix when the name is known', () => {
    expect(isChunkingSupported({ fileType: '', name: 'data.xlsx' })).toBe(true);
    // browsers report `.ts` as MPEG transport stream video
    expect(isChunkingSupported({ fileType: 'video/mp2t', name: 'index.ts' })).toBe(true);
    expect(isChunkingSupported({ fileType: 'application/pdf', name: 'paper.pdf' })).toBe(true);
  });

  it.each(['video/mp4', 'video/webm'])(
    'allows manual transcription of %s by MIME type',
    (fileType) => {
      expect(isChunkingSupported({ fileType, name: 'recording' })).toBe(true);
      expect(isChunkingSupported({ fileType })).toBe(true);
      expect(isChunkingSupported({ automatic: true, fileType, name: 'renamed.txt' })).toBe(false);
    },
  );

  it('keeps unsupported containers and audio out of the transcription path', () => {
    expect(isChunkingSupported({ fileType: 'video/quicktime', name: 'lesson.mov' })).toBe(false);
    expect(isChunkingSupported({ fileType: 'audio/webm', name: 'lesson.webm' })).toBe(false);
    expect(getChunkingLoaderType('lesson.mp4')).toBeUndefined();
  });

  it('falls back to the MIME heuristic when the name is missing', () => {
    expect(isChunkingSupported({ fileType: 'image/png' })).toBe(false);
    expect(isChunkingSupported({ fileType: 'application/pdf', name: null })).toBe(true);
  });
});
