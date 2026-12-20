import {
  AGENT_DOCUMENT_CATEGORY,
  AGENT_DOCUMENT_FILE_TYPE,
  AGENT_DOCUMENT_SOURCE_TYPE,
} from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import { getDocumentRenderMode } from '../documentRenderMode';

describe('getDocumentRenderMode', () => {
  /** @example File associations take precedence over filename-based editor selection. */
  it('keeps uploads in the file view, including after the backing file is removed', () => {
    /** @example A Markdown upload is still a file, not an editable page. */
    expect(getDocumentRenderMode({ fileId: 'file-1', filename: 'note.md' })).toEqual({
      mode: 'file',
    });
    /** @example A removed file displays a missing-file state instead of a blank editor. */
    expect(getDocumentRenderMode({ fileId: null, sourceType: 'file' })).toEqual({ mode: 'file' });
  });

  it('returns editor for SKILL.md skill index', () => {
    expect(getDocumentRenderMode({ fileType: 'skills/index', title: 'SKILL.md' })).toEqual({
      mode: 'editor',
    });
  });

  it('returns editor when filename ends with .md', () => {
    expect(getDocumentRenderMode({ filename: 'note.md', title: 'note' })).toEqual({
      mode: 'editor',
    });
  });

  it('returns editor when filename ends with .mdx', () => {
    expect(getDocumentRenderMode({ filename: 'note.mdx', title: 'note' })).toEqual({
      mode: 'editor',
    });
  });

  it('returns editor for agent document metadata even when filename has no extension', () => {
    expect(
      getDocumentRenderMode({
        fileType: AGENT_DOCUMENT_FILE_TYPE,
        filename: 'workflow-note',
        sourceType: AGENT_DOCUMENT_SOURCE_TYPE,
        title: 'workflow-note',
      }),
    ).toEqual({ mode: 'editor' });
  });

  it('returns editor for derived document category', () => {
    expect(
      getDocumentRenderMode({
        category: AGENT_DOCUMENT_CATEGORY,
        filename: 'draft',
        title: 'draft',
      }),
    ).toEqual({ mode: 'editor' });
  });

  it('returns highlight for agent document metadata with explicit code filename', () => {
    expect(
      getDocumentRenderMode({
        fileType: AGENT_DOCUMENT_FILE_TYPE,
        filename: 'config.json',
        sourceType: AGENT_DOCUMENT_SOURCE_TYPE,
        title: 'config',
      }),
    ).toEqual({
      language: 'json',
      mode: 'highlight',
    });
  });

  it('returns highlight with detected language for known code filenames', () => {
    expect(getDocumentRenderMode({ filename: 'topic_call.txt', title: 'topic_call' })).toEqual({
      language: 'txt',
      mode: 'highlight',
    });
    expect(getDocumentRenderMode({ filename: 'config.json', title: 'config' })).toEqual({
      language: 'json',
      mode: 'highlight',
    });
  });

  it('returns editor when filename is missing (notebook markdown document)', () => {
    expect(
      getDocumentRenderMode({ fileType: 'markdown', filename: null, title: 'Meeting notes' }),
    ).toEqual({ mode: 'editor' });
  });

  it('returns editor when filename is missing regardless of title extension shape', () => {
    expect(getDocumentRenderMode({ fileType: 'note', title: 'plans.draft' })).toEqual({
      mode: 'editor',
    });
    expect(getDocumentRenderMode({ fileType: 'agent/plan', title: 'Untitled' })).toEqual({
      mode: 'editor',
    });
  });

  it('renders an HTML page in the HTML view, whatever its filename', () => {
    expect(getDocumentRenderMode({ fileType: 'custom/html', filename: 'Goal report' })).toEqual({
      mode: 'html',
    });
    /** @example A `.html` title does not turn the page into a source view. */
    expect(getDocumentRenderMode({ fileType: 'custom/html', filename: 'report.html' })).toEqual({
      mode: 'html',
    });
    /** @example A knowledge-base page carries a placeholder mirror file but keeps its body inline. */
    expect(
      getDocumentRenderMode({
        fileId: 'kb-mirror',
        fileType: 'custom/html',
        filename: 'Goal report',
        sourceType: 'api',
      }),
    ).toEqual({ mode: 'html' });
    /** @example An uploaded HTML file has a MIME type and is still a file. */
    expect(
      getDocumentRenderMode({ fileId: 'file-1', fileType: 'text/html', filename: 'a.html' }),
    ).toEqual({ mode: 'file' });
  });

  it('opens a knowledge-base page in the editor, not as its placeholder mirror file', () => {
    /** @example Every page created in a library gets a placeholder file row; its body is `content`. */
    expect(
      getDocumentRenderMode({
        fileId: 'kb-mirror',
        fileType: 'custom/document',
        filename: '10 分钟把你的智能体接入 Slack｜LobeHub × Slack',
        sourceType: 'api',
      }),
    ).toEqual({ mode: 'editor' });
    /** @example An uploaded Markdown file in a library has a MIME type and is still a file. */
    expect(
      getDocumentRenderMode({ fileId: 'file-1', fileType: 'text/markdown', filename: 'note.md' }),
    ).toEqual({ mode: 'file' });
  });
});
