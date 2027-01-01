import { isChunkingUnsupported, isTranscriptVideo } from '@/utils/isChunkingUnsupported';

import { SUPPORT_TEXT_LIST } from './file';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from './splitter/separators';
import { type FileLoaderType } from './types';

/**
 * Resolve which built-in chunking loader handles a file, by filename.
 * Video transcription bypasses the built-in document loaders.
 */
export const getChunkingLoaderType = (filename: string): FileLoaderType | undefined => {
  const name = filename.split(/[/\\]/).at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return;

  const extension = name.slice(dot + 1).toLowerCase();
  switch (extension) {
    case 'csv':
    case 'doc':
    case 'docx':
    case 'epub':
    case 'ipynb':
    case 'pdf': {
      return extension;
    }
    case 'md':
    case 'mdx': {
      return 'markdown';
    }
    case 'pptx': {
      return 'ppt';
    }
    case 'tex': {
      return 'latex';
    }
    case 'xlsx': {
      return 'excel';
    }
  }

  if (SUPPORTED_LANGUAGES.includes(extension as SupportedLanguage)) return 'code';
  if (SUPPORT_TEXT_LIST.includes(extension)) return 'text';
};

/**
 * Document eligibility follows the loader registry. Video transcription can send
 * the file to a provider, so only an explicit chunk action may start it.
 */
export const isChunkingSupported = ({
  automatic = false,
  fileType,
  name,
}: {
  automatic?: boolean;
  fileType?: string | null;
  name?: string | null;
}): boolean => {
  if (isTranscriptVideo(fileType)) return !automatic;
  if (name) return !!getChunkingLoaderType(name);

  return !isChunkingUnsupported(fileType ?? '');
};
