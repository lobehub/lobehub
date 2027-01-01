export const isChunkingUnsupported = (fileType: string): boolean => {
  if (fileType.startsWith('image')) return true;
  if (fileType.startsWith('video')) return true;
  if (fileType.startsWith('audio')) return true;
  return false; // false doesn't mean supported, it means we don't know
};

// Video transcription is opt-in. Ordinary uploads still use the document-only check above.
export const VIDEO_TRANSCRIPT_MIME_TYPES = ['video/mp4', 'video/webm'];

export const isTranscriptVideo = (fileType?: string | null): boolean =>
  !!fileType && VIDEO_TRANSCRIPT_MIME_TYPES.includes(fileType);
