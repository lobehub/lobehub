'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { VideoGenerationApiName } from '../../types';

const stringValue = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

const compactId = (id: string) => (id.length > 14 ? `${id.slice(0, 7)}…${id.slice(-4)}` : id);

interface VideoGenerationInspectorArgs {
  generationId?: unknown;
  model?: unknown;
  prompt?: unknown;
  provider?: unknown;
}

const defaultLabels = {
  [VideoGenerationApiName.generateVideo]: 'Generate video',
  [VideoGenerationApiName.getVideoGenerationStatus]: 'Check video status',
  [VideoGenerationApiName.getVideoModelParameters]: 'Inspect model parameters',
  [VideoGenerationApiName.listVideoModels]: 'List video models',
};

const VideoGenerationInspector = memo<BuiltinInspectorProps<VideoGenerationInspectorArgs, unknown>>(
  ({ apiName, args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const currentArgs = { ...partialArgs, ...args };
    const provider = stringValue(currentArgs.provider);
    const model = stringValue(currentArgs.model);
    const prompt = stringValue(currentArgs.prompt);
    const generationId = stringValue(currentArgs.generationId);
    const defaultLabel =
      defaultLabels[apiName as VideoGenerationApiName] ?? defaultLabels.generateVideo;
    const label = t(`builtins.builtin-video-generation.apiName.${apiName}`, {
      defaultValue: defaultLabel,
    });

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        meta={[model, provider]}
        title={label}
        subject={
          apiName === VideoGenerationApiName.generateVideo
            ? prompt
            : apiName === VideoGenerationApiName.getVideoGenerationStatus &&
              generationId &&
              compactId(generationId)
        }
      />
    );
  },
);

VideoGenerationInspector.displayName = 'VideoGenerationInspector';

export const VideoGenerationInspectors: { [key: string]: BuiltinInspector } = {
  [VideoGenerationApiName.generateVideo]: VideoGenerationInspector as BuiltinInspector,
  [VideoGenerationApiName.getVideoGenerationStatus]: VideoGenerationInspector as BuiltinInspector,
  [VideoGenerationApiName.getVideoModelParameters]: VideoGenerationInspector as BuiltinInspector,
  [VideoGenerationApiName.listVideoModels]: VideoGenerationInspector as BuiltinInspector,
};

export { VideoGenerationInspector };
