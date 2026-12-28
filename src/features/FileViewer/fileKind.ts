import { MARKDOWN_MIME_TYPES } from '@lobechat/const';
import { getModelFormat } from '@lobechat/utils/modelPreview';

import { isHtmlFile } from '@/components/HtmlPreview';

import { isAudioFile, isPdfFile } from './fileType';

// File type definitions
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];
const IMAGE_MIME_TYPES = new Set([
  'image/jpg',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
]);

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.ogg'];
const VIDEO_MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/ogg', 'mp4', 'webm', 'ogg']);

// Markdown renders as rich text (with a raw toggle) instead of the highlighted
// source view — must be checked before the code fallback, whose lists also
// contain the md/mdx extensions and MIME types.
const MARKDOWN_EXTENSIONS = ['.md', '.mdx', '.markdown'];
const MARKDOWN_FILE_MIME_TYPES = new Set(['md', 'mdx', 'markdown', ...MARKDOWN_MIME_TYPES]);

const MSDOC_EXTENSIONS = ['.doc', '.docx', '.odt', '.ppt', '.pptx', '.xls', '.xlsx'];
const MSDOC_MIME_TYPES = new Set([
  'doc',
  'docx',
  'odt',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

// Archive file types - not supported for preview
const ARCHIVE_EXTENSIONS = ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.tgz'];
const ARCHIVE_MIME_TYPES = new Set([
  'zip',
  'rar',
  '7z',
  'application/zip',
  'application/x-zip-compressed',
  'application/x-rar-compressed',
  'application/x-7z-compressed',
  'application/x-tar',
  'application/gzip',
  'application/x-gzip',
  'application/x-bzip2',
  'application/x-xz',
]);

// Helper function to check file type
// Note: fileType is matched exactly against the MIME set; substring matching would let
// generic values like `custom/document` bleed into MSDoc via the `doc` substring.
const matchesFileType = (
  fileType: string | undefined,
  fileName: string | undefined,
  extensions: string[],
  mimeTypes: Set<string>,
): boolean => {
  const lowerFileType = fileType?.toLowerCase();
  const lowerFileName = fileName?.toLowerCase();

  if (lowerFileType && mimeTypes.has(lowerFileType)) {
    return true;
  }

  if (lowerFileName && extensions.some((ext) => lowerFileName.endsWith(ext))) {
    return true;
  }

  return false;
};

/** The renderer a file goes to; `code` is also where unknown bytes are looked at. */
export type FileKind =
  | 'archive'
  | 'audio'
  | 'code'
  | 'html'
  | 'image'
  | 'markdown'
  | 'model'
  | 'office'
  | 'pdf'
  | 'video';

interface FileFields {
  fileName: string;
  fileType?: string;
  path?: string | null;
}

/** The order matters: a name can match several lists, and the first one that fits wins. */
export const getFileKind = ({ fileName, fileType, path }: FileFields): FileKind => {
  if (getModelFormat(fileName, fileType)) return 'model';
  if (isPdfFile({ fileName, fileType, path })) return 'pdf';

  const matches = (extensions: string[], mimeTypes: Set<string>) =>
    matchesFileType(fileType, fileName, extensions, mimeTypes);

  if (matches(IMAGE_EXTENSIONS, IMAGE_MIME_TYPES)) return 'image';
  // Checked before video so `audio/ogg` / `audio/webm` play as audio.
  if (isAudioFile({ fileName, fileType })) return 'audio';
  if (matches(VIDEO_EXTENSIONS, VIDEO_MIME_TYPES)) return 'video';
  // Before code files to avoid false matches (e.g. 'doc' contains 'c').
  if (matches(ARCHIVE_EXTENSIONS, ARCHIVE_MIME_TYPES)) return 'archive';
  if (matches(MSDOC_EXTENSIONS, MSDOC_MIME_TYPES)) return 'office';
  // HTML files render as a sandboxed preview before the broader code-file fallback.
  if (isHtmlFile({ fileName, fileType })) return 'html';
  if (matches(MARKDOWN_EXTENSIONS, MARKDOWN_FILE_MIME_TYPES)) return 'markdown';
  // Byte detection replaces a code-extension list: unknown extensions can still contain text. The
  // loader checks bytes and caps downloads; anything else falls back to the download view.
  return 'code';
};
