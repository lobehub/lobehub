'use client';

import {
  ActionIcon,
  Divider,
  Flexbox,
  InputNumber,
  Segmented,
  SliderWithInput,
  Switch,
  Tabs,
  Text,
} from '@lobehub/ui';
import { Clock3, Dices } from 'lucide-react';
import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { loginRequired } from '@/components/Error/loginRequiredNotification';
import { ModelIcon } from '@/components/LobeIcons';
import Action from '@/features/ChatInput/ActionBar/components/Action';
import ModelSwitchPanel from '@/features/ModelSwitchPanel';
import PromptTransformAction from '@/features/PromptTransform/PromptTransformAction';
import { useFetchAiVideoConfig } from '@/hooks/useFetchAiVideoConfig';
import { useIsDark } from '@/hooks/useIsDark';
import { usePermission } from '@/hooks/usePermission';
import { useQueryState } from '@/hooks/useQueryParam';
import {
  ConfigAction,
  GenerationMediaModeSegment,
  GenerationModelNotice,
  GenerationPromptBlockedNotice,
  GenerationPromptInput,
  GenerationVisibilitySelector,
  InlineVideoFrames,
  useGenerationModelAction,
  useVideoGenerationModelNotice,
} from '@/routes/(main)/(create)/features/GenerationInput';
import { AspectRatioSelect } from '@/routes/(main)/(create)/image/features/ConfigPanel';
import Select from '@/routes/(main)/(create)/image/features/ConfigPanel/components/Select';
import VideoModelItem from '@/routes/(main)/(create)/video/features/ConfigPanel/components/ModelSelect/VideoModelItem';
import { aiProviderSelectors, useAiInfraStore } from '@/store/aiInfra';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/slices/auth/selectors';
import { useVideoStore } from '@/store/video';
import {
  createVideoSelectors,
  generationBatchSelectors,
  videoGenerationConfigSelectors,
  videoGenerationTopicSelectors,
} from '@/store/video/selectors';
import { useVideoGenerationConfigParam } from '@/store/video/slices/generationConfig/hooks';
import type { VideoImageInputMode } from '@/store/video/slices/generationConfig/imageInputMode';
import { useDensityTokens } from '@/styles/density';
import type { VideoGenerationAsset } from '@/types/generation';
import { generateUniqueSeeds } from '@/utils/number';

import { revealVideoGeneration, useVideoVersionMap } from '../GenerationFeed/videoVersion';
import EditingVideoHeader from './EditingVideoHeader';
import PromptTitle from './Title';
import { useVideoReferenceUpload } from './useVideoReferenceUpload';

interface PromptInputProps {
  disableAnimation?: boolean;
  showTitle?: boolean;
}

const isSupportedParamSelector = videoGenerationConfigSelectors.isSupportedParam;
const isImageInputSlotEnabledSelector = videoGenerationConfigSelectors.isImageInputSlotEnabled;

const AspectRatioItem = memo(() => {
  const { allowed: canCreate } = usePermission('create_content');
  const { value, setValue, enumValues } = useVideoGenerationConfigParam('aspectRatio');
  const options = useMemo(
    () => (enumValues ?? []).map((v) => ({ label: v, value: v })),
    [enumValues],
  );

  if (options.length === 0) return null;

  return (
    <AspectRatioSelect
      options={options}
      value={value}
      onChange={(v) => {
        if (!canCreate) return;

        setValue(v as any);
      }}
    />
  );
});

const SizeItem = memo(() => {
  const { allowed: canCreate } = usePermission('create_content');
  const { value, setValue, enumValues } = useVideoGenerationConfigParam('size');

  const options = useMemo(
    () =>
      enumValues?.map((size) => ({
        label: size,
        value: size,
      })) ?? [],
    [enumValues],
  );

  if (options.length === 0) return null;

  return (
    <Select
      options={options}
      value={value}
      onChange={(next) => {
        if (!canCreate) return;

        setValue(next);
      }}
    />
  );
});

const ResolutionItem = memo(() => {
  const { allowed: canCreate } = usePermission('create_content');
  const { value, setValue, enumValues } = useVideoGenerationConfigParam('resolution');
  const options = useMemo(
    () => (enumValues ?? []).map((v) => ({ disabled: !canCreate, key: v, label: v })),
    [enumValues, canCreate],
  );

  if (options.length === 0) return null;

  return (
    <Tabs
      activeKey={value}
      items={options}
      style={{ width: '100%' }}
      styles={{
        list: { display: 'flex', width: '100%' },
        tab: { flex: 1 },
      }}
      onChange={(key) => {
        if (!canCreate) return;

        setValue(key as any);
      }}
    />
  );
});

const DurationItem = memo(() => {
  const { allowed: canCreate } = usePermission('create_content');
  const { value, setValue, min, max, step, enumValues } = useVideoGenerationConfigParam('duration');

  const options = useMemo(
    () =>
      enumValues && enumValues.length > 0
        ? enumValues.map((v) => ({
            disabled: !canCreate,
            key: String(v),
            label: String(v),
          }))
        : [],
    [enumValues, canCreate],
  );

  if (options.length > 0) {
    return (
      <Tabs
        activeKey={String(value ?? min)}
        items={options}
        style={{ width: '100%' }}
        styles={{
          list: { display: 'flex', width: '100%' },
          tab: { flex: 1 },
        }}
        onChange={(key) => {
          if (!canCreate) return;

          setValue(Number(key) as any);
        }}
      />
    );
  }

  return (
    <SliderWithInput
      disabled={!canCreate}
      max={max}
      min={min}
      step={step ?? 1}
      value={value ?? min}
      onChange={(v) => {
        if (!canCreate) return;

        setValue(v as any);
      }}
    />
  );
});

const SeedItem = memo(() => {
  const { t } = useTranslation('video');
  const { allowed: canCreate } = usePermission('create_content');
  const { value, setValue } = useVideoGenerationConfigParam('seed');

  const handleRandomize = useCallback(() => {
    if (!canCreate) return;

    setValue(generateUniqueSeeds(1)[0] as any);
  }, [canCreate, setValue]);

  return (
    <Flexbox horizontal gap={4}>
      <InputNumber
        disabled={!canCreate}
        min={0}
        placeholder={t('config.seed.random')}
        step={1}
        style={{ width: '100%' }}
        value={value}
        onChange={(v) => {
          if (!canCreate) return;

          setValue(v as any);
        }}
      />
      <Action
        disabled={!canCreate}
        icon={Dices}
        title={t('config.seed.random')}
        onClick={handleRandomize}
      />
    </Flexbox>
  );
});

interface SwitchItemProps {
  label: string;
  paramName: 'cameraFixed' | 'generateAudio' | 'watermark' | 'webSearch';
}

const SwitchItem = memo<SwitchItemProps>(({ label, paramName }) => {
  const { allowed: canCreate } = usePermission('create_content');
  const { value, setValue } = useVideoGenerationConfigParam(paramName);

  return (
    <Flexbox horizontal align="center" justify="space-between" padding={'0 2px'}>
      <Text weight={500}>{label}</Text>
      <Switch
        checked={!!value}
        disabled={!canCreate}
        onChange={(checked) => {
          if (!canCreate) return;

          setValue(checked as any);
        }}
      />
    </Flexbox>
  );
});

const PromptExtendItem = memo(() => {
  const { t } = useTranslation('video');
  const { allowed: canCreate } = usePermission('create_content');
  const { value, setValue, enumValues } = useVideoGenerationConfigParam('promptExtend');

  const options =
    enumValues?.map((item) => ({
      disabled: !canCreate,
      key: item,
      label: t(`config.promptExtend.options.${item}`, { defaultValue: item }),
    })) ?? [];

  if (options.length > 0) {
    return (
      <Flexbox gap={6}>
        <Text weight={500}>{t('config.promptExtend.label')}</Text>
        <Tabs
          activeKey={value as string}
          items={options}
          style={{ width: '100%' }}
          styles={{
            list: { display: 'flex', width: '100%' },
            tab: { flex: 1 },
          }}
          onChange={(key) => {
            if (!canCreate) return;

            setValue(key as any);
          }}
        />
      </Flexbox>
    );
  }

  return (
    <Flexbox horizontal align="center" justify="space-between" padding={'0 2px'}>
      <Text weight={500}>{t('config.promptExtend.label')}</Text>
      <Switch
        checked={!!value}
        disabled={!canCreate}
        onChange={(checked) => {
          if (!canCreate) return;

          setValue(checked as any);
        }}
      />
    </Flexbox>
  );
});

const PromptInput = ({ showTitle = false }: PromptInputProps) => {
  const isDarkMode = useIsDark();
  const { t } = useTranslation('video');
  const { allowed: canCreate } = usePermission('create_content');
  const { value, setValue } = useVideoGenerationConfigParam('prompt');
  const { value: imageUrl, setValue: setImageUrl } = useVideoGenerationConfigParam('imageUrl');
  const {
    value: imageUrls,
    setValue: setImageUrls,
    maxCount: imageUrlsMaxCount,
    maxFileSize: imageUrlsMaxFileSize,
  } = useVideoGenerationConfigParam('imageUrls');
  const { maxFileSize: imageUrlMaxFileSize } = useVideoGenerationConfigParam('imageUrl');
  const { value: endImageUrl, setValue: setEndImageUrl } =
    useVideoGenerationConfigParam('endImageUrl');
  const isCreating = useVideoStore(createVideoSelectors.isCreating);
  const createVideo = useVideoStore((s) => s.createVideo);
  const cancelEditingVideo = useVideoStore((s) => s.cancelEditingVideo);
  const blockedPrompt = useVideoStore(createVideoSelectors.blockedPrompt);
  const dismissBlockedPrompt = useVideoStore((s) => s.dismissBlockedPrompt);
  // Editing the prompt dismisses the notice: it only describes the submitted text.
  const isPromptBlocked = blockedPrompt !== undefined && blockedPrompt === value;
  const editingGenerationId = useVideoStore(createVideoSelectors.editingGenerationId);
  const currentGenerationBatches = useVideoStore(generationBatchSelectors.currentGenerationBatches);
  const editingBatch = useMemo(() => {
    if (!editingGenerationId) return undefined;

    return currentGenerationBatches.find((batch) =>
      batch.generations.some((generation) => generation.id === editingGenerationId),
    );
  }, [currentGenerationBatches, editingGenerationId]);
  const setModelAndProviderOnSelect = useVideoStore((s) => s.setModelAndProviderOnSelect);
  const activeGenerationTopicId = useVideoStore(
    videoGenerationTopicSelectors.activeGenerationTopicId,
  );
  const activeGenerationTopic = useVideoStore((s) =>
    activeGenerationTopicId
      ? videoGenerationTopicSelectors.getGenerationTopicById(activeGenerationTopicId)(s)
      : undefined,
  );
  const newGenerationTopicVisibility = useVideoStore(
    videoGenerationTopicSelectors.newGenerationTopicVisibility,
  );
  const setNewGenerationTopicVisibility = useVideoStore((s) => s.setNewGenerationTopicVisibility);
  const currentModel = useVideoStore(videoGenerationConfigSelectors.model);
  const currentProvider = useVideoStore(videoGenerationConfigSelectors.provider);
  const enabledVideoModelList = useAiInfraStore(aiProviderSelectors.enabledVideoModelList);
  const isModelConfigReady = useAiInfraStore((s) =>
    aiProviderSelectors.isInitAiProviderRuntimeState(s),
  );
  const { notice: modelNotice, isModelUnavailable } = useVideoGenerationModelNotice();
  const isInit = useVideoStore((s) => s.isInit);
  const isSupportImageUrl = useVideoStore(isImageInputSlotEnabledSelector('imageUrl'));
  const isSupportImageUrls = useVideoStore(isImageInputSlotEnabledSelector('imageUrls'));
  const isSupportEndImageUrl = useVideoStore(isImageInputSlotEnabledSelector('endImageUrl'));
  const hasImageInputMode = useVideoStore(videoGenerationConfigSelectors.hasImageInputMode);
  const imageInputMode = useVideoStore(videoGenerationConfigSelectors.imageInputMode);
  const setImageInputMode = useVideoStore((s) => s.setImageInputMode);
  const isSupportAspectRatio = useVideoStore(isSupportedParamSelector('aspectRatio'));
  const isSupportResolution = useVideoStore(isSupportedParamSelector('resolution'));
  const isSupportSize = useVideoStore(isSupportedParamSelector('size'));
  const isSupportDuration = useVideoStore(isSupportedParamSelector('duration'));
  const isSupportSeed = useVideoStore(isSupportedParamSelector('seed'));
  const isSupportGenerateAudio = useVideoStore(isSupportedParamSelector('generateAudio'));
  const isSupportPromptExtend = useVideoStore(isSupportedParamSelector('promptExtend'));
  const isSupportWatermark = useVideoStore(isSupportedParamSelector('watermark'));
  const isSupportCameraFixed = useVideoStore(isSupportedParamSelector('cameraFixed'));
  const isSupportWebSearch = useVideoStore(isSupportedParamSelector('webSearch'));
  const isLogin = useUserStore(authSelectors.isLogin);
  const { value: duration } = useVideoGenerationConfigParam('duration');
  const { handleUploadFiles, handleUploadFrameFiles, invalidateFrameUpload, uploadingPreviews } =
    useVideoReferenceUpload();
  const versionMap = useVideoVersionMap();
  const { modelAction, modelIconSize } = useGenerationModelAction();
  const { space4xl } = useDensityTokens();
  const inputWrapperRef = useRef<HTMLDivElement>(null);
  useFetchAiVideoConfig();

  // Entering edit mode starts from the feed card, so move focus to the input to
  // let users type the change right away.
  useEffect(() => {
    if (!editingGenerationId) return;

    inputWrapperRef.current?.querySelector('textarea')?.focus();
  }, [editingGenerationId]);

  const handleEditingKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (!editingGenerationId || e.key !== 'Escape' || e.nativeEvent.isComposing) return;
      if (!(e.target instanceof HTMLTextAreaElement)) return;

      e.preventDefault();
      cancelEditingVideo();
    },
    [cancelEditingVideo, editingGenerationId],
  );

  // Read query parameters
  const [promptParam, setPromptParam] = useQueryState('prompt');
  const [modelParam, setModelParam] = useQueryState('model');
  const hasProcessedPrompt = useRef(false);
  const hasProcessedModel = useRef(false);

  const handleGenerate = async () => {
    if (!canCreate) return;

    if (!isLogin) {
      loginRequired.redirect();
      return;
    }

    await createVideo();
  };

  useEffect(() => {
    if (modelParam && !hasProcessedModel.current && isInit) {
      const targetModel = modelParam;

      for (const providerGroup of enabledVideoModelList) {
        const found = providerGroup.children.some((m) => m.id === targetModel);
        if (found) {
          setModelAndProviderOnSelect(targetModel, providerGroup.id);
          break;
        }
      }

      hasProcessedModel.current = true;
      setModelParam(null);
    }
  }, [modelParam, isInit, enabledVideoModelList, setModelAndProviderOnSelect, setModelParam]);

  // Auto-fill and auto-send when prompt query parameter is present
  useEffect(() => {
    if (promptParam && !hasProcessedPrompt.current && isLogin && canCreate) {
      // Bail WITHOUT consuming the param while the model deep-link is still settling
      // or the provider runtime config isn't ready — otherwise a valid deep link
      // permanently skips auto-generate (see lobehub/lobehub#17400):
      // 1. `?model=` still present: the model effect hasn't applied it yet, so
      //    `isModelUnavailable` in this closure is stale (from the pre-model render).
      //    Consuming now would set `hasProcessedPrompt` / clear the param before the
      //    model resolves. Instead we wait; once the model effect clears `modelParam`
      //    this effect re-runs with a fresh `isModelUnavailable` for the applied model.
      // 2. Config not ready: the resolver returns undefined (so `isModelUnavailable`
      //    is `false`) while the aiProvider runtime state is still loading, which would
      //    auto-fire against a possibly-disabled provider. Wait until it settles.
      // 3. Generation config not initialized: before `initializeVideoConfig` finishes,
      //    the selection is still the hard-coded default, so availability would be
      //    evaluated against a model the init step is about to replace.
      if (modelParam || !isModelConfigReady || !isInit) return;

      const decodedPrompt = decodeURIComponent(promptParam);

      setValue(decodedPrompt);

      hasProcessedPrompt.current = true;

      setPromptParam(null);

      // Config is ready and the selected model is genuinely unavailable — this path
      // bypasses the generate button, so without the guard it would fire a request
      // against a disabled provider (see lobehub/lobehub#17400).
      if (isModelUnavailable) return;

      const timeoutId = window.setTimeout(async () => {
        await createVideo();
      }, 100);

      return () => {
        window.clearTimeout(timeoutId);
      };
    }
  }, [
    promptParam,
    modelParam,
    isLogin,
    canCreate,
    isModelConfigReady,
    isInit,
    isModelUnavailable,
    setValue,
    setPromptParam,
    createVideo,
  ]);

  const showInlineFrames = isSupportImageUrl || isSupportImageUrls || isSupportEndImageUrl;
  const framePreviewUrls = useMemo(
    () => [imageUrl, ...(imageUrls ?? [])].filter(Boolean) as string[],
    [imageUrl, imageUrls],
  );
  const hasRefImages = framePreviewUrls.length > 0 || Boolean(endImageUrl);
  const isReferenceMode = hasImageInputMode && imageInputMode === 'reference';
  const aspectRatioFollowsFrames = useVideoStore(
    videoGenerationConfigSelectors.aspectRatioFollowsFrames,
  );
  const editingGeneration = editingBatch?.generations.find(
    (generation) => generation.id === editingGenerationId,
  );
  const editingAsset = editingGeneration?.asset as VideoGenerationAsset | null | undefined;
  const displayVisibility = activeGenerationTopic
    ? activeGenerationTopic.visibility === 'private'
      ? 'private'
      : 'public'
    : newGenerationTopicVisibility;
  const visibilityLockedReason = activeGenerationTopicId
    ? t('topic.visibility.existingLocked')
    : undefined;
  const maxCount = useMemo(() => {
    let count = 0;
    if (isSupportImageUrl) count += 1;
    if (isSupportImageUrls) count += imageUrlsMaxCount ?? 4;
    return count;
  }, [isSupportImageUrl, isSupportImageUrls, imageUrlsMaxCount]);

  const handleAddImage = useCallback(
    (data: string | { dimensions?: { height: number; width: number }; url: string }) => {
      if (!canCreate) return;

      const url = typeof data === 'string' ? data : data?.url;
      if (!url) return;
      if (framePreviewUrls.length >= maxCount) return;

      if (isSupportImageUrl && !imageUrl) {
        setImageUrl(url);
      } else if (isSupportImageUrls) {
        setImageUrls([...(imageUrls ?? []), url] as any);
      } else if (isSupportImageUrl) {
        setImageUrl(url);
      }
    },
    [
      isSupportImageUrl,
      isSupportImageUrls,
      imageUrl,
      imageUrls,
      setImageUrl,
      setImageUrls,
      framePreviewUrls.length,
      maxCount,
      canCreate,
    ],
  );

  const handleRemoveImage = useCallback(
    (url: string) => {
      if (!canCreate) return;

      if (url === imageUrl) {
        invalidateFrameUpload('imageUrl');
        setImageUrl(null);
      } else {
        setImageUrls((imageUrls ?? []).filter((item) => item !== url) as any);
      }
    },
    [canCreate, imageUrl, imageUrls, invalidateFrameUpload, setImageUrl, setImageUrls],
  );

  const handleEndImageChange = useCallback(
    (data: string | { dimensions?: { height: number; width: number }; url: string } | null) => {
      if (!canCreate) return;

      if (data === null) {
        invalidateFrameUpload('endImageUrl');
        setEndImageUrl(null as any);
        return;
      }
      const url = typeof data === 'string' ? data : data?.url;
      setEndImageUrl((url ?? null) as any);
    },
    [canCreate, invalidateFrameUpload, setEndImageUrl],
  );

  return (
    <Flexbox gap={space4xl} width={'100%'}>
      {showTitle && <PromptTitle />}
      <GenerationModelNotice notice={modelNotice} ns={'video'} />
      <Flexbox gap={8}>
        <div ref={inputWrapperRef} onKeyDownCapture={handleEditingKeyDown}>
          <GenerationPromptInput
            disableGenerate={!isInit || isModelUnavailable || uploadingPreviews.length > 0}
            disabled={!canCreate}
            isCreating={isCreating}
            isDarkMode={isDarkMode}
            value={value}
            generateLabel={
              editingGenerationId
                ? t('generation.actions.generateEdit')
                : t('generation.actions.generate')
            }
            generatingLabel={
              editingGenerationId
                ? t('generation.status.editing')
                : t('generation.status.generating')
            }
            header={
              editingGenerationId || isPromptBlocked ? (
                <>
                  {editingGenerationId && (
                    <EditingVideoHeader
                      coverUrl={editingAsset?.coverUrl || editingAsset?.thumbnailUrl}
                      prompt={editingBatch?.prompt}
                      version={versionMap.get(editingGenerationId)?.version ?? 1}
                      onCancel={cancelEditingVideo}
                      onLocate={() => revealVideoGeneration(editingGenerationId)}
                    />
                  )}
                  {isPromptBlocked && (
                    <GenerationPromptBlockedNotice onClose={dismissBlockedPrompt} />
                  )}
                </>
              ) : undefined
            }
            inlineContent={
              showInlineFrames ? (
                <Flexbox gap={6}>
                  {hasImageInputMode && !editingGenerationId && (
                    <Segmented<VideoImageInputMode>
                      disabled={!canCreate}
                      size={'small'}
                      value={imageInputMode}
                      options={[
                        { label: t('config.imageInputMode.frames'), value: 'frames' },
                        { label: t('config.imageInputMode.reference'), value: 'reference' },
                      ]}
                      onChange={setImageInputMode}
                    />
                  )}
                  <InlineVideoFrames
                    endImageUrl={endImageUrl}
                    imageUrl={imageUrl}
                    imageUrls={imageUrls}
                    isSupportEndImage={isSupportEndImageUrl}
                    maxCount={maxCount}
                    maxFileSize={imageUrlsMaxFileSize ?? imageUrlMaxFileSize}
                    numberReferences={isReferenceMode}
                    uploadingPreviews={uploadingPreviews}
                    addLabel={
                      hasImageInputMode && !isReferenceMode && !imageUrl
                        ? t('config.imageUrl.label')
                        : undefined
                    }
                    onEndImageChange={handleEndImageChange}
                    onImageUrlsChange={handleAddImage}
                    onRemoveImageUrl={handleRemoveImage}
                    onUploadFiles={handleUploadFiles}
                    onUploadFrameFiles={handleUploadFrameFiles}
                    onImageChange={(data) => {
                      if (data === null) {
                        handleRemoveImage(imageUrl || '');
                        return;
                      }
                      handleAddImage(data);
                    }}
                  />
                </Flexbox>
              ) : undefined
            }
            leftActions={
              <Flexbox
                horizontal
                align={'center'}
                gap={4}
                style={canCreate ? undefined : { opacity: 0.5, pointerEvents: 'none' }}
              >
                <GenerationMediaModeSegment mode={'video'} />
                {editingGenerationId ? (
                  <ActionIcon
                    disabled
                    icon={<ModelIcon model={currentModel ?? ''} size={modelIconSize} />}
                    size={modelAction}
                    title={t('generation.editing.modelLocked')}
                  />
                ) : (
                  <ModelSwitchPanel
                    ModelItemComponent={VideoModelItem}
                    enabledList={enabledVideoModelList}
                    model={currentModel ?? undefined}
                    openOnHover={false}
                    placement="topLeft"
                    pricingMode="video"
                    provider={currentProvider ?? undefined}
                    onModelChange={async ({ model, provider }) => {
                      if (!canCreate) return;

                      setModelAndProviderOnSelect(model, provider);
                    }}
                  >
                    <ActionIcon
                      icon={<ModelIcon model={currentModel ?? ''} size={modelIconSize} />}
                      size={modelAction}
                    />
                  </ModelSwitchPanel>
                )}
                <ConfigAction
                  title={t('config.title', { defaultValue: 'Config' })}
                  content={
                    <Flexbox gap={12}>
                      {isSupportAspectRatio && (
                        <Flexbox gap={6}>
                          <Text fontSize={12}>{t('config.aspectRatio.label')}</Text>
                          {aspectRatioFollowsFrames ? (
                            <Text fontSize={12} type={'secondary'}>
                              {t('config.aspectRatio.followStartFrame')}
                            </Text>
                          ) : (
                            <AspectRatioItem />
                          )}
                        </Flexbox>
                      )}
                      {isSupportResolution && (
                        <Flexbox gap={6}>
                          <Text fontSize={12}>{t('config.resolution.label')}</Text>
                          <ResolutionItem />
                        </Flexbox>
                      )}
                      {isSupportSize && (
                        <Flexbox gap={6}>
                          <Text fontSize={12}>{t('config.size.label')}</Text>
                          <SizeItem />
                        </Flexbox>
                      )}
                      {isSupportSeed && (
                        <Flexbox gap={6}>
                          <Text fontSize={12}>{t('config.seed.label')}</Text>
                          <SeedItem />
                        </Flexbox>
                      )}
                      {(isSupportGenerateAudio ||
                        isSupportCameraFixed ||
                        isSupportWatermark ||
                        isSupportPromptExtend ||
                        isSupportWebSearch) && <Divider style={{ marginBlock: 4 }} />}
                      {isSupportGenerateAudio && (
                        <SwitchItem
                          label={t('config.generateAudio.label')}
                          paramName={'generateAudio'}
                        />
                      )}
                      {isSupportCameraFixed && (
                        <SwitchItem
                          label={t('config.cameraFixed.label')}
                          paramName={'cameraFixed'}
                        />
                      )}
                      {isSupportWatermark && (
                        <SwitchItem label={t('config.watermark.label')} paramName={'watermark'} />
                      )}
                      {isSupportPromptExtend && <PromptExtendItem />}
                      {isSupportWebSearch && (
                        <SwitchItem label={t('config.webSearch.label')} paramName={'webSearch'} />
                      )}
                    </Flexbox>
                  }
                />
                {isSupportDuration && (
                  <Action
                    icon={Clock3}
                    trigger={'click'}
                    popover={{
                      content: <DurationItem />,
                      minWidth: 220,
                      title: t('config.duration.label'),
                    }}
                    title={[t('config.duration.label'), duration ? `${duration}s` : '']
                      .filter(Boolean)
                      .join(' ')}
                  />
                )}
              </Flexbox>
            }
            placeholder={
              editingGenerationId
                ? t('config.prompt.editPlaceholder')
                : isReferenceMode && hasRefImages
                  ? t('config.prompt.placeholderWithReference')
                  : hasRefImages
                    ? t('config.prompt.placeholderWithRef')
                    : t('config.prompt.placeholder')
            }
            rightActions={
              <>
                <PromptTransformAction
                  mode={'video'}
                  prompt={value}
                  onPromptChange={(next) => {
                    if (!canCreate) return;

                    setValue(next as any);
                  }}
                />
                <GenerationVisibilitySelector
                  disabledReason={visibilityLockedReason}
                  visibility={displayVisibility}
                  onChange={setNewGenerationTopicVisibility}
                />
              </>
            }
            onGenerate={handleGenerate}
            onValueChange={setValue}
          />
        </div>
      </Flexbox>
    </Flexbox>
  );
};

export default PromptInput;
