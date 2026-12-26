'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { GenerateImageState } from '../../types';
import { ImageGenerationApiName } from '../../types';
import { getGenerateImageLabelTense } from './generateImageLabel';

const stringValue = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

const compactId = (id: string) => (id.length > 14 ? `${id.slice(0, 7)}…${id.slice(-4)}` : id);

interface ImageGenerationInspectorArgs {
  generationId?: unknown;
  model?: unknown;
  prompt?: unknown;
  provider?: unknown;
}

const defaultLabels = {
  [ImageGenerationApiName.generateImage]: 'Generate image',
  [ImageGenerationApiName.getImageGenerationStatus]: 'Check image status',
  [ImageGenerationApiName.getImageModelParameters]: 'Inspect model parameters',
  [ImageGenerationApiName.listImageModels]: 'List image models',
};

const ImageGenerationInspector = memo<
  BuiltinInspectorProps<ImageGenerationInspectorArgs, Partial<GenerateImageState>>
>(({ apiName, args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');
  const currentArgs = { ...partialArgs, ...args };
  const provider = stringValue(currentArgs.provider);
  const model = stringValue(currentArgs.model);
  const prompt = stringValue(currentArgs.prompt);
  const generationId = stringValue(currentArgs.generationId);
  const defaultLabel =
    defaultLabels[apiName as ImageGenerationApiName] ?? defaultLabels.generateImage;
  const isGenerateImage = apiName === ImageGenerationApiName.generateImage;
  const isRunning = isArgumentsStreaming || isLoading;
  // The canvas below carries model / count / status, so this row only names the
  // action — and switches tense so old history doesn't read as still running.
  const tense = getGenerateImageLabelTense(isRunning, pluginState);
  const label = isGenerateImage
    ? tense === 'neutral'
      ? t('builtins.lobe-image-generation.apiName.generateImage')
      : t(`builtins.lobe-image-generation.apiName.generateImage.${tense}`)
    : t(`builtins.lobe-image-generation.apiName.${apiName}`, {
        defaultValue: defaultLabel,
      });

  return (
    <InspectorRow
      active={isRunning}
      meta={!isGenerateImage && [model, provider]}
      title={label}
      subject={
        apiName === ImageGenerationApiName.generateImage
          ? prompt
          : apiName === ImageGenerationApiName.getImageGenerationStatus &&
            generationId &&
            compactId(generationId)
      }
    />
  );
});

ImageGenerationInspector.displayName = 'ImageGenerationInspector';

export const ImageGenerationInspectors: { [key: string]: BuiltinInspector } = {
  [ImageGenerationApiName.generateImage]: ImageGenerationInspector as BuiltinInspector,
  [ImageGenerationApiName.getImageGenerationStatus]: ImageGenerationInspector as BuiltinInspector,
  [ImageGenerationApiName.getImageModelParameters]: ImageGenerationInspector as BuiltinInspector,
  [ImageGenerationApiName.listImageModels]: ImageGenerationInspector as BuiltinInspector,
};

export { ImageGenerationInspector };
