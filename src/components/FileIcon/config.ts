import { cssVar } from '@lobehub/ui';

const SLIDES_EXTENSIONS = new Set(['ppt', 'pptx']);

export const isSlidesExtension = (extension?: string): boolean =>
  !!extension && SLIDES_EXTENSIONS.has(extension.toLowerCase());

export const mimeTypeMap: Record<string, string> = {
  csv: '#43aa55',
  doc: '#2b56b1',
  docx: '#2b56b1',
  pdf: '#de2429',
  ppt: cssVar.volcano,
  pptx: cssVar.volcano,
  text: '#607180',
  txt: '#607180',
  xls: '#2f6d3f',
  xlsx: '#2f6d3f',
};

export type FileIconResolution =
  { kind: 'slides' } | { color: string; filetype: string; kind: 'badge' } | { kind: 'material' };

export const resolveFileIcon = (fileName?: string): FileIconResolution => {
  if (!fileName || !fileName.includes('.')) return { kind: 'material' };

  const ext = fileName.split('.').pop()?.toLowerCase();
  if (!ext || !Object.hasOwn(mimeTypeMap, ext)) return { kind: 'material' };

  if (isSlidesExtension(ext)) return { kind: 'slides' };

  return { color: mimeTypeMap[ext], filetype: ext.toUpperCase(), kind: 'badge' };
};
