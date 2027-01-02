import { toast } from '@lobehub/ui';
import { t } from 'i18next';
import { type RuntimeVideoGenParams, type RuntimeVideoGenParamsKeys } from 'model-bank';
import { supportsConversationalVideoEditReferences } from 'model-bank/standardParameters';

import { handleLobeHubModelDeprecatedError } from '@/business/client/handleLobeHubModelDeprecatedError';
import { isGenerationPromptModerationError } from '@/business/client/isGenerationPromptModerationError';
import { videoService } from '@/services/video';
import { type StoreSetter } from '@/store/types';
import { preserveSupportedParams } from '@/store/utils/preserveSupportedParams';
import { type GenerationConfig } from '@/types/generation';

import { type VideoStore } from '../../store';
import { generationBatchSelectors } from '../generationBatch/selectors';
import { getVideoModelAndDefaults } from '../generationConfig/action';
import { videoGenerationConfigSelectors } from '../generationConfig/selectors';
import { generationTopicSelectors } from '../generationTopic';
import { restoreEditingDraft } from './editingDraft';
import type { VideoEditingDraftSnapshot } from './initialState';
import { createVideoSelectors } from './selectors';

type Setter = StoreSetter<VideoStore>;

interface StartEditingVideoParams {
  generationId: string;
  model: string;
  provider: string;
  sourceParameters?: GenerationConfig;
}

const EDIT_INPUT_PARAMETER_KEYS = new Set([
  'endImageUrl',
  'imageUrl',
  'imageUrls',
  'prompt',
  'task',
]);

const cloneEditingDraft = (store: VideoStore): VideoEditingDraftSnapshot => ({
  imageInputMode: store.imageInputMode,
  model: store.model,
  parameters: {
    ...store.parameters,
    ...(store.parameters.imageUrls ? { imageUrls: [...store.parameters.imageUrls] } : {}),
  },
  parametersSchema: store.parametersSchema,
  provider: store.provider,
  stashedImageInputs: store.stashedImageInputs,
});

export const createCreateVideoSlice = (set: Setter, get: () => VideoStore, _api?: unknown) =>
  new CreateVideoActionImpl(set, get, _api);

export class CreateVideoActionImpl {
  readonly #get: () => VideoStore;
  readonly #set: Setter;

  constructor(set: Setter, get: () => VideoStore, _api?: unknown) {
    void _api;
    this.#set = set;
    this.#get = get;
  }

  createVideo = async (): Promise<void> => {
    if (this.#get().uploadingImagePreviews.length > 0) return;

    this.#set(
      { blockedPrompt: undefined, isCreating: true },
      false,
      'createVideo/startCreateVideo',
    );

    const store = this.#get();
    const parameters = videoGenerationConfigSelectors.parameters(store);
    const provider = videoGenerationConfigSelectors.provider(store);
    const model = videoGenerationConfigSelectors.model(store);
    const activeGenerationTopicId = generationTopicSelectors.activeGenerationTopicId(store);
    const { createGenerationTopic, switchGenerationTopic, setTopicBatchLoaded } = store;

    if (!parameters) {
      throw new TypeError('parameters is not initialized');
    }

    if (!parameters.prompt) {
      throw new TypeError('prompt is empty');
    }

    // Validate: end frame requires start frame (driven by model schema)
    const parametersSchema = videoGenerationConfigSelectors.parametersSchema(store);
    const endImageUrlSchema = parametersSchema?.endImageUrl;
    if (
      endImageUrlSchema &&
      'requiresImageUrl' in endImageUrlSchema &&
      endImageUrlSchema.requiresImageUrl &&
      parameters.endImageUrl &&
      !parameters.imageUrl &&
      !parameters.imageUrls?.length
    ) {
      toast.warning({
        description: t('generation.validation.endFrameRequiresStartFrame', { ns: 'video' }),
        duration: 3000,
      });
      this.#set({ isCreating: false }, false, 'createVideo/endCreateVideo');
      return;
    }

    const isSubmittedDraftCurrent = (state: VideoStore) =>
      state.editingGenerationId === store.editingGenerationId && state.parameters === parameters;

    const submittedEdit = store.editingDraftSnapshot;
    const isSubmittedPromptCurrent = (state: VideoStore) =>
      state.parameters.prompt === parameters.prompt &&
      (submittedEdit
        ? state.editingDraftSnapshot === submittedEdit
        : state.editingGenerationId === store.editingGenerationId &&
          state.model === store.model &&
          state.provider === store.provider);

    let finalTopicId = activeGenerationTopicId;

    // 1. Create generation topic if not exists
    const generationTopicId = activeGenerationTopicId;
    let isNewTopic = false;

    if (!generationTopicId) {
      isNewTopic = true;
      const prompts = [parameters.prompt];
      const newGenerationTopicId = await createGenerationTopic(prompts);
      finalTopicId = newGenerationTopicId;

      // 2. Initialize empty batch array to avoid skeleton screen
      setTopicBatchLoaded(newGenerationTopicId);

      // 3. Switch to the new topic (now it has empty data, so no skeleton screen)
      switchGenerationTopic(newGenerationTopicId);
    }

    try {
      // 3. If it's a new topic, set the creating state after topic creation
      if (isNewTopic) {
        this.#set(
          { isCreatingWithNewTopic: true },
          false,
          'createVideo/startCreateVideoWithNewTopic',
        );
      }

      // 4. Create video via service
      await videoService.createVideo({
        generationTopicId: finalTopicId!,
        model,
        params: parameters as any,
        previousGenerationId: store.editingGenerationId,
        provider,
      });

      // 5. Refresh generation batches to show the new batch
      if (!isNewTopic) {
        await this.#get().refreshGenerationBatches();
      }

      // 6. Restore the original draft after an edit, or clear a regular generation prompt
      this.#set(
        (state) => {
          if (!isSubmittedDraftCurrent(state)) return state;

          if (state.editingGenerationId) {
            return state.uploadingImagePreviews.length === 0 ? restoreEditingDraft(state) : state;
          }

          return { parameters: { ...state.parameters, prompt: '' } };
        },
        false,
        'createVideo/clearPrompt',
      );
    } catch (error) {
      // A rejected prompt is shown on the prompt input, where the user fixes it.
      if (isGenerationPromptModerationError(error)) {
        this.#set(
          (state) =>
            isSubmittedPromptCurrent(state) ? { blockedPrompt: parameters.prompt } : state,
          false,
          'createVideo/promptBlocked',
        );
      }
      handleLobeHubModelDeprecatedError(error);
      throw error;
    } finally {
      // 7. Reset all creating states
      if (isNewTopic) {
        this.#set(
          { isCreating: false, isCreatingWithNewTopic: false },
          false,
          'createVideo/endCreateVideoWithNewTopic',
        );
      } else {
        this.#set({ isCreating: false }, false, 'createVideo/endCreateVideo');
      }
    }
  };

  dismissBlockedPrompt = (): void => {
    this.#set({ blockedPrompt: undefined }, false, 'dismissBlockedPrompt');
  };

  cancelEditingVideo = (): void => {
    if (!this.#get().editingGenerationId) return;
    this.#set((state) => restoreEditingDraft(state), false, 'cancelEditingVideo');
  };

  recreateVideo = async (generationBatchId: string): Promise<void> => {
    this.#set({ isCreating: true }, false, 'recreateVideo/start');

    const store = this.#get();
    const activeGenerationTopicId = generationTopicSelectors.activeGenerationTopicId(store);
    if (!activeGenerationTopicId) {
      throw new Error('No active generation topic');
    }

    const { removeGenerationBatch } = store;
    const batch = generationBatchSelectors.getGenerationBatchByBatchId(generationBatchId)(store)!;

    try {
      await removeGenerationBatch(generationBatchId, activeGenerationTopicId);

      await videoService.createVideo({
        generationTopicId: activeGenerationTopicId,
        model: batch.model,
        params: batch.config as any,
        provider: batch.provider,
      });

      await store.refreshGenerationBatches();
    } catch (error) {
      // Regenerating reuses the batch's prompt, not the input's, so there is no
      // input to annotate; fall back to a toast.
      if (isGenerationPromptModerationError(error)) {
        toast.error(t('generation.promptModeration.blocked', { ns: 'common' }));
      }
      handleLobeHubModelDeprecatedError(error);
      throw error;
    } finally {
      this.#set({ isCreating: false }, false, 'recreateVideo/end');
    }
  };

  startEditingVideo = ({
    generationId,
    model,
    provider,
    sourceParameters,
  }: StartEditingVideoParams): void => {
    const store = this.#get();
    // Keep the creation draft active until its pending uploads have landed.
    if (createVideoSelectors.isCreationUploadPending(store)) return;

    const { defaultValues, parametersSchema } = getVideoModelAndDefaults(model, provider);
    // Carry the source video's settings over, but not its prompt or input media.
    const carriedKeys = Object.keys(parametersSchema).filter(
      (key) => !EDIT_INPUT_PARAMETER_KEYS.has(key),
    ) as RuntimeVideoGenParamsKeys[];
    const parameters = preserveSupportedParams(
      (sourceParameters ?? {}) as RuntimeVideoGenParams,
      defaultValues,
      parametersSchema,
      carriedKeys,
    );

    this.#set(
      {
        blockedPrompt: undefined,
        // A fresh snapshot identity keeps a pending result tied to this edit.
        editingDraftSnapshot: { ...(store.editingDraftSnapshot ?? cloneEditingDraft(store)) },
        editingGenerationId: generationId,
        imageInputMode: supportsConversationalVideoEditReferences(model)
          ? 'reference'
          : store.imageInputMode,
        model,
        /**
         * Switching from one edit source to another keeps the typed instruction: it is
         * usually still what the user wants, and clearing it would silently lose input.
         */
        parameters: {
          ...parameters,
          prompt: store.editingGenerationId ? store.parameters.prompt : '',
        },
        parametersSchema,
        provider,
        stashedImageInputs: {},
        // Uploads started in an abandoned draft cannot land in this edit.
        uploadingImagePreviews: [],
      },
      false,
      `startEditingVideo/${generationId}`,
    );
  };
}

export type CreateVideoAction = Pick<CreateVideoActionImpl, keyof CreateVideoActionImpl>;
