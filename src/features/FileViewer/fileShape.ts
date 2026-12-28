import { getFileKind } from './fileKind';

export type FileShape =
  'article' | 'code' | 'file' | 'paper' | 'picture' | 'sheet' | 'slides' | 'video' | 'webPage';

const SHEET = /\.xlsx?$|^xlsx?$|spreadsheet|ms-excel/i;
const SLIDES = /\.pptx?$|^pptx?$|presentation|ms-powerpoint/i;

interface FileFields {
  fileName?: string | null;
  fileType?: string | null;
  path?: string | null;
}

/** The drawing that stands in for a file while it loads. */
export const getFileShape = ({ fileName, fileType, path }: FileFields): FileShape => {
  // Without a name the code viewer would be the answer; nothing is known yet instead.
  if (!fileName) return 'file';

  const kind = getFileKind({ fileName, fileType: fileType ?? undefined, path });
  switch (kind) {
    case 'pdf': {
      return 'paper';
    }
    case 'office': {
      const is = (pattern: RegExp) => pattern.test(fileName) || pattern.test(fileType ?? '');
      if (is(SHEET)) return 'sheet';
      if (is(SLIDES)) return 'slides';
      return 'paper';
    }
    case 'image': {
      return 'picture';
    }
    case 'markdown': {
      return 'article';
    }
    case 'html': {
      return 'webPage';
    }
    case 'video': {
      return 'video';
    }
    case 'code': {
      return 'code';
    }
    default: {
      return 'file';
    }
  }
};
