export type VoiceMessageUploadError = 'send' | 'unsupported' | 'upload';

export type VoiceMessageUploadStatus = 'failed' | 'sending' | 'uploading';

/** One attachment of a message whose files are still uploading. */
export interface PendingUploadItemState {
  /** 0–100. */
  progress: number;
  status: 'done' | 'failed' | 'uploading';
}

/**
 * Upload state of a user message shown before its files finished uploading: a voice
 * recording, or a composer message sent while its attachments were still uploading.
 */
export interface VoiceMessageUploadState {
  error?: VoiceMessageUploadError;
  /** Per-attachment state, keyed by the attachment id the local row renders. */
  items?: Record<string, PendingUploadItemState>;
  /** `attachments`: a composer message sent while its attachments uploaded; absent for voice. */
  kind?: 'attachments';
  progress: number;
  status: VoiceMessageUploadStatus;
}

export interface ChatVoiceMessageState {
  /**
   * Keyed by message id. Covers every pending-upload message (voice recordings and composer
   * attachments); the name predates the attachment case.
   */
  voiceMessageUploadMap: Record<string, VoiceMessageUploadState>;
}

export const initialVoiceMessageState: ChatVoiceMessageState = {
  voiceMessageUploadMap: {},
};
