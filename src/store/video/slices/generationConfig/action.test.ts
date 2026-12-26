import { act, renderHook } from '@testing-library/react';
import {
  type AIVideoModelCard,
  extractVideoDefaultValues,
  type RuntimeVideoGenParams,
  type VideoModelParamsSchema,
} from 'model-bank';
import googleModels from 'model-bank/google';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useVideoStore } from '@/store/video';
import { videoGenerationConfigSelectors } from '@/store/video/selectors';

import { useVideoGenerationConfigParam } from './hooks';
import { getImageInputSlots } from './imageInputMode';

const modelASchema: VideoModelParamsSchema = {
  prompt: { default: '' },
  imageUrl: { default: '' },
  endImageUrl: { default: '' },
  duration: { default: 5, min: 1, max: 10 },
};

const modelBSchema: VideoModelParamsSchema = {
  prompt: { default: '' },
  imageUrl: { default: '' },
  endImageUrl: { default: '' },
  duration: { default: 3, min: 1, max: 10 },
};

const seedanceSchema: VideoModelParamsSchema = {
  prompt: { default: '' },
  imageUrls: { default: [], maxCount: 9 },
  endImageUrl: { default: null },
};

const minimaxH3Schema: VideoModelParamsSchema = {
  prompt: { default: '' },
  imageUrl: { default: null },
  imageUrls: { default: [], maxCount: 7 },
  endImageUrl: { default: null },
};

const testVideoModels: AIVideoModelCard[] = [
  {
    id: 'video-model-a',
    displayName: 'Video Model A',
    type: 'video',
    parameters: modelASchema,
    releasedAt: '2025-01-01',
  },
  {
    id: 'video-model-b',
    displayName: 'Video Model B',
    type: 'video',
    parameters: modelBSchema,
    releasedAt: '2025-01-02',
  },
  {
    id: 'seedance-2-0',
    displayName: 'Seedance 2.0',
    type: 'video',
    parameters: seedanceSchema,
    releasedAt: '2026-01-01',
  },
  {
    id: 'minimax-h3',
    displayName: 'MiniMax H3',
    type: 'video',
    parameters: minimaxH3Schema,
    releasedAt: '2026-07-31',
  },
];

const omni12Model = 'gemini-omni-1.2-flash';

const mockProviders = [
  {
    id: 'google',
    name: 'Google',
    children: googleModels.filter((model) => model.id === omni12Model),
  },
  {
    id: 'provider-a',
    name: 'Provider A',
    children: [testVideoModels[0], testVideoModels[2]],
  },
  {
    id: 'provider-b',
    name: 'Provider B',
    children: [testVideoModels[1], testVideoModels[3]],
  },
];

vi.mock('@/store/aiInfra', () => ({
  aiProviderSelectors: {
    enabledVideoModelList: vi.fn(() => mockProviders),
  },
  getAiInfraStoreState: vi.fn(() => ({})),
}));

const modelBDefaultValues = extractVideoDefaultValues(modelBSchema);

beforeEach(() => {
  vi.clearAllMocks();

  useVideoStore.setState({
    editingGenerationId: 'generation-source',
    isInit: true,
    model: 'video-model-a',
    provider: 'provider-a',
    parametersSchema: modelASchema,
    parameters: {
      prompt: 'initial prompt',
      imageUrl: 'start-frame.png',
      endImageUrl: 'end-frame.png',
      duration: 6,
    } as RuntimeVideoGenParams,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('video generationConfig actions', () => {
  it('should preserve prompt and frame images when switching model', () => {
    const { result } = renderHook(() => useVideoStore());

    act(() => {
      result.current.setParamOnInput('prompt', 'cinematic sunset');
      result.current.setParamOnInput('imageUrl', 'start-custom.png');
      result.current.setParamOnInput('endImageUrl', 'end-custom.png');
      result.current.setParamOnInput('duration', 8);
    });

    act(() => {
      result.current.setModelAndProviderOnSelect('video-model-b', 'provider-b');
    });

    expect(result.current.parameters).toEqual({
      ...modelBDefaultValues,
      prompt: 'cinematic sunset',
      imageUrl: 'start-custom.png',
      endImageUrl: 'end-custom.png',
    });
    expect(result.current.parameters?.duration).toBe(modelBDefaultValues.duration);
    expect(result.current.editingGenerationId).toBeUndefined();
  });

  it('should clamp preserved reference images to the next model limit', () => {
    const imageUrls = Array.from({ length: 9 }, (_, index) => `reference-${index}.png`);
    useVideoStore.setState({
      model: 'seedance-2-0',
      parameters: {
        endImageUrl: 'end-frame.png',
        imageUrls,
        prompt: 'preserve references',
      } as RuntimeVideoGenParams,
      parametersSchema: seedanceSchema,
      provider: 'provider-a',
    });

    const { result } = renderHook(() => useVideoStore());

    act(() => {
      result.current.setModelAndProviderOnSelect('minimax-h3', 'provider-b');
    });

    // References switch MiniMax H3 into reference mode, where the end frame joins the pool
    expect(result.current.imageInputMode).toBe('reference');
    expect(result.current.parameters).toEqual({
      endImageUrl: null,
      imageUrl: null,
      imageUrls: imageUrls.slice(0, 7),
      prompt: 'preserve references',
    });
  });
});

describe('image input mode', () => {
  const setMinimaxH3 = (parameters: RuntimeVideoGenParams) =>
    useVideoStore.setState({
      editingGenerationId: undefined,
      imageInputMode: 'frames',
      model: 'minimax-h3',
      parameters,
      parametersSchema: minimaxH3Schema,
      provider: 'provider-b',
      stashedImageInputs: {},
    });

  it('keeps frames mode when switching to a model with frames and references', () => {
    const { result } = renderHook(() => useVideoStore());

    act(() => {
      result.current.setModelAndProviderOnSelect('minimax-h3', 'provider-b');
    });

    expect(result.current.imageInputMode).toBe('frames');
    expect(videoGenerationConfigSelectors.aspectRatioFollowsFrames(result.current)).toBe(true);
    expect(result.current.parameters).toMatchObject({
      endImageUrl: 'end-frame.png',
      imageUrl: 'start-frame.png',
      imageUrls: [],
    });
  });

  it('submits only the active mode images and restores the other mode on switch back', () => {
    setMinimaxH3({
      endImageUrl: 'end.png',
      imageUrl: 'start.png',
      imageUrls: [],
      prompt: 'p',
    } as RuntimeVideoGenParams);
    const { result } = renderHook(() => useVideoStore());

    act(() => {
      result.current.setImageInputMode('reference');
    });
    expect(result.current.parameters).toMatchObject({
      endImageUrl: null,
      imageUrl: null,
      imageUrls: [],
    });

    act(() => {
      result.current.setParamOnInput('imageUrls', ['ref.png']);
      result.current.setImageInputMode('frames');
    });
    expect(result.current.parameters).toMatchObject({
      endImageUrl: 'end.png',
      imageUrl: 'start.png',
      imageUrls: [],
    });

    act(() => {
      result.current.setImageInputMode('reference');
    });
    expect(result.current.parameters).toMatchObject({
      endImageUrl: null,
      imageUrl: null,
      imageUrls: ['ref.png'],
    });
  });

  it('lands an upload that finishes after a mode switch in the mode it started in', () => {
    setMinimaxH3({ imageUrl: null, imageUrls: [], prompt: 'p' } as RuntimeVideoGenParams);
    const { result } = renderHook(() => useVideoStore());

    act(() => {
      result.current.setImageInputMode('reference');
    });
    // The user switches to Frames while a References upload is still in flight.
    act(() => {
      result.current.setImageInputMode('frames');
      result.current.setImageInputForMode('reference', 'imageUrls', ['late-ref.png']);
    });
    expect(result.current.parameters).toMatchObject({ imageUrl: null, imageUrls: [] });
    expect(
      videoGenerationConfigSelectors.imageInputsOfMode('reference')(useVideoStore.getState()),
    ).toEqual({ imageUrls: ['late-ref.png'] });

    act(() => {
      result.current.setImageInputForMode('frames', 'imageUrl', 'start.png');
      result.current.setImageInputMode('reference');
    });
    expect(result.current.parameters).toMatchObject({
      imageUrl: null,
      imageUrls: ['late-ref.png'],
    });
  });

  it('reuses settings in the mode their images imply', () => {
    const { result } = renderHook(() => useVideoStore());

    act(() => {
      result.current.reuseVideoSettings('minimax-h3', 'provider-b', {
        imageUrl: 'start.png',
        imageUrls: ['ref.png'],
        prompt: 'reuse',
      } as RuntimeVideoGenParams);
    });
    expect(result.current.imageInputMode).toBe('reference');
    expect(result.current.parameters).toMatchObject({
      imageUrl: null,
      imageUrls: ['start.png', 'ref.png'],
      prompt: 'reuse',
    });

    act(() => {
      result.current.reuseVideoSettings('minimax-h3', 'provider-b', {
        imageUrl: 'start.png',
        imageUrls: [],
        prompt: 'reuse frames',
      } as RuntimeVideoGenParams);
    });
    expect(result.current.imageInputMode).toBe('frames');
    expect(result.current.parameters).toMatchObject({ imageUrl: 'start.png', imageUrls: [] });
  });
});

describe('uploading image previews', () => {
  it('should append and remove in-flight upload previews', () => {
    const { result } = renderHook(() => useVideoStore());

    act(() => {
      useVideoStore.setState({ uploadingImagePreviews: [] });
    });

    act(() => {
      result.current.addUploadingImagePreviews(['blob:a', 'blob:b']);
    });
    expect(result.current.uploadingImagePreviews).toEqual(['blob:a', 'blob:b']);

    act(() => {
      result.current.addUploadingImagePreviews(['blob:c']);
    });
    expect(result.current.uploadingImagePreviews).toEqual(['blob:a', 'blob:b', 'blob:c']);

    act(() => {
      result.current.removeUploadingImagePreviews(['blob:a', 'blob:c']);
    });
    expect(result.current.uploadingImagePreviews).toEqual(['blob:b']);
  });
});

describe('Gemini Omni 1.2 input modes and duration', () => {
  beforeEach(() => {
    useVideoStore.setState({
      imageInputMode: 'frames',
      parameters: { prompt: 'A rotating square' },
      stashedImageInputs: {},
    });
    useVideoStore.getState().setModelAndProviderOnSelect(omni12Model, 'google');
  });

  it('reduces the control maximum and selected duration when an end frame is added', () => {
    const { result } = renderHook(() => useVideoGenerationConfigParam('duration'));

    expect(result.current.max).toBe(15);
    act(() => result.current.setValue(15));
    expect(result.current.value).toBe(15);

    act(() => {
      useVideoStore.getState().setImageInputForMode('frames', 'imageUrl', 'start.png');
      useVideoStore.getState().setImageInputForMode('frames', 'endImageUrl', 'end.png');
    });

    expect(result.current).toMatchObject({ max: 10, value: 10 });
    expect(videoGenerationConfigSelectors.aspectRatioFollowsFrames(useVideoStore.getState())).toBe(
      false,
    );
    act(() => result.current.setValue(15));
    expect(result.current.value).toBe(10);

    act(() => useVideoStore.getState().setImageInputForMode('frames', 'endImageUrl', null));
    expect(result.current.max).toBe(15);
  });

  it('admits six references separately from frame inputs and clamps restored frame duration', () => {
    const references = Array.from({ length: 6 }, (_, index) => index + '.png');

    useVideoStore.getState().setImageInputForMode('frames', 'imageUrl', 'start.png');
    useVideoStore.getState().setImageInputForMode('frames', 'endImageUrl', 'end.png');
    useVideoStore.getState().setImageInputMode('reference');
    useVideoStore.getState().setImageInputForMode('reference', 'imageUrls', references);
    useVideoStore.getState().setParamOnInput('duration', 15);

    const referenceState = useVideoStore.getState();
    expect(
      getImageInputSlots(referenceState.parametersSchema, referenceState.imageInputMode),
    ).toEqual({ endImageUrl: false, imageUrl: false, imageUrls: true });
    expect(referenceState.parameters).toMatchObject({
      duration: 15,
      endImageUrl: null,
      imageUrl: null,
      imageUrls: references,
    });

    useVideoStore.getState().setImageInputMode('frames');
    expect(useVideoStore.getState().parameters).toMatchObject({
      duration: 10,
      endImageUrl: 'end.png',
      imageUrl: 'start.png',
      imageUrls: [],
    });
  });

  it('reuses a single imageUrls start frame with an end image as interpolation', () => {
    useVideoStore.getState().reuseVideoSettings(omni12Model, 'google', {
      duration: 15,
      endImageUrl: 'end.png',
      imageUrls: ['start.png'],
      prompt: 'Reuse interpolation',
    });

    expect(useVideoStore.getState()).toMatchObject({
      imageInputMode: 'frames',
      parameters: { duration: 10, endImageUrl: 'end.png', imageUrl: 'start.png', imageUrls: [] },
    });
  });

  it('keeps a single imageUrls entry without an end frame in reference mode', () => {
    useVideoStore.getState().reuseVideoSettings(omni12Model, 'google', {
      duration: 15,
      imageUrls: ['reference.png'],
      prompt: 'Reuse a reference',
    });

    expect(useVideoStore.getState()).toMatchObject({
      imageInputMode: 'reference',
      parameters: { duration: 15, endImageUrl: null, imageUrl: null, imageUrls: ['reference.png'] },
    });
  });

  it('normalizes a previously stored overlong frame configuration when reused', () => {
    useVideoStore.getState().reuseVideoSettings(omni12Model, 'google', {
      duration: 15,
      endImageUrl: 'end.png',
      imageUrl: 'start.png',
      prompt: 'A rotating square',
    });

    expect(useVideoStore.getState().parameters).toMatchObject({
      duration: 10,
      endImageUrl: 'end.png',
      imageUrl: 'start.png',
    });
  });
});
