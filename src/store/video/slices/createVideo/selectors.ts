import { type VideoStore } from '../../store';

const blockedPrompt = (state: VideoStore) => state.blockedPrompt;
const editingGenerationId = (state: VideoStore) => state.editingGenerationId;
const isCreating = (state: VideoStore) => state.isCreating;
const isCreatingWithNewTopic = (state: VideoStore) => state.isCreatingWithNewTopic;
const isCreationUploadPending = (state: VideoStore) =>
  !state.editingGenerationId && state.uploadingImagePreviews.length > 0;

export const createVideoSelectors = {
  blockedPrompt,
  editingGenerationId,
  isCreating,
  isCreatingWithNewTopic,
  isCreationUploadPending,
};
