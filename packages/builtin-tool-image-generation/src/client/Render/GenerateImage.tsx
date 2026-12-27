'use client';

import { ToolResult, ToolResultStatus } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Button, PreviewGroup, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useRenderBusinessImageToolError } from '@/business/client/hooks/useRenderBusinessImageToolError';
import { downloadPreviewImage } from '@/features/Conversation/Messages/components/downloadPreviewImage';
import { normalizeAsyncError } from '@/libs/swr/normalizeError';

import { parseStorageBlock } from '../../storageBlock';
import type { GeneratedImageTask, GenerateImageParams, GenerateImageState } from '../../types';
import { resolveAspectRatio } from '../components/aspectRatio';
import { peekGenerationClock } from '../components/generationClock';
import ImageCanvas from '../components/ImageCanvas';
import ImageCanvasGrid from '../components/ImageCanvasGrid';
import {
  getStateAssetUrl,
  getStateErrorDetail,
  getTaskAssetUrl,
  getTaskErrorDetail,
  isTerminalStatus,
  useGenerationStatus,
} from '../components/useGenerationStatus';

const styles = stylex.create({
  caption: {
    overflow: 'hidden',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextQuaternary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  root: { display: 'flex', flexDirection: 'column', gap: '8px' },
});

const GenerationTile = memo<{
  index: number;
  parameters?: Record<string, unknown>;
  /**
   * Shared footprint for multi-image grids. Omitted for a lone image, which
   * takes the real ratio of its own asset once it lands.
   */
  ratio?: number;
  startedAt?: number;
  task: GeneratedImageTask;
}>(({ index, parameters, ratio: sharedRatio, startedAt, task }) => {
  const { t } = useTranslation('plugin');
  const shouldFetchStatus = !isTerminalStatus(task.status);
  const { data, error, isLoading, isValidating, retry } = useGenerationStatus(
    {
      asyncTaskId: task.asyncTaskId,
      generationId: task.generationId,
    },
    shouldFetchStatus,
  );

  const status =
    (error ? 'error' : undefined) ||
    data?.status ||
    task.status ||
    (isLoading ? 'processing' : 'pending');
  const url = getTaskAssetUrl(task) || getStateAssetUrl(data);
  const errorDetail =
    error instanceof Error ? error.message : getTaskErrorDetail(task) || getStateErrorDetail(data);
  const canRetry = Boolean(error) && normalizeAsyncError(error).retryable;
  const ratio =
    sharedRatio ?? resolveAspectRatio(parameters, task.asset ?? data?.generation?.asset);

  return (
    <ImageCanvas
      alt={t('builtins.lobe-image-generation.render.imageAlt', { index: index + 1 })}
      badge={t(`builtins.lobe-image-generation.render.status.${status}`)}
      ratio={ratio}
      seed={index}
      startedAt={startedAt}
      url={url}
      onDownload={downloadPreviewImage}
    >
      {status === 'error' && !url && (
        <>
          <Text as={'span'} color={cssVar.colorError} fontSize={12}>
            {errorDetail || t('builtins.lobe-image-generation.render.status.error')}
          </Text>
          {canRetry && (
            <Button loading={isValidating} size={'small'} onClick={retry}>
              {t('builtins.lobe-image-generation.render.retry')}
            </Button>
          )}
        </>
      )}
    </ImageCanvas>
  );
});

GenerationTile.displayName = 'GenerationTile';

const getPluginErrorMessage = (pluginError: unknown): string | undefined => {
  if (!pluginError) return undefined;
  if (typeof pluginError === 'string') return pluginError;
  if (
    typeof pluginError === 'object' &&
    'message' in pluginError &&
    typeof pluginError.message === 'string'
  ) {
    return pluginError.message;
  }
  return undefined;
};

export const GenerateImageRender = memo<
  BuiltinRenderProps<GenerateImageParams, GenerateImageState>
>(({ apiName, args, messageId, pluginError, pluginState, toolCallId }) => {
  const { t } = useTranslation(['plugin', 'error']);
  const generations = pluginState?.generations ?? [];
  const businessError = useRenderBusinessImageToolError({
    apiName,
    args,
    errors: generations.map((task) => task.error),
    messageId,
    pluginError,
    toolCallId,
  });
  const hasSucceededGeneration = generations.some(
    (task) => task.status === 'success' || Boolean(getTaskAssetUrl(task)),
  );

  if (businessError && !hasSucceededGeneration) {
    return <div {...stylex.props(styles.root)}>{businessError}</div>;
  }

  if (pluginError && generations.length === 0) {
    const message = getPluginErrorMessage(pluginError);
    const storageBlockKey = parseStorageBlock(message)?.localeKey;

    return (
      <ToolResult>
        <ToolResultStatus
          title={t('builtins.lobe-image-generation.render.generationFailed')}
          tone={'error'}
        >
          {storageBlockKey ? t(storageBlockKey, { ns: 'error' }) : message}
        </ToolResultStatus>
      </ToolResult>
    );
  }

  if (generations.length === 0) return null;

  const provider = pluginState?.provider || args?.provider;
  const model = pluginState?.model || args?.model;
  const parameters = args?.parameters;
  // Canvases in a grid share one footprint so a finished image never resizes
  // its cell out of line with the ones still generating.
  const gridRatio = resolveAspectRatio(parameters, generations[0]?.asset);
  const isGrid = generations.length > 1;

  return (
    <div {...stylex.props(styles.root)}>
      <PreviewGroup preview={{ onDownload: downloadPreviewImage }}>
        <ImageCanvasGrid count={generations.length} ratio={gridRatio}>
          {generations.map((task, index) => (
            <GenerationTile
              index={index}
              key={`${task.generationId}-${task.asyncTaskId}`}
              parameters={parameters}
              ratio={isGrid ? gridRatio : undefined}
              startedAt={peekGenerationClock(toolCallId)}
              task={task}
            />
          ))}
        </ImageCanvasGrid>
      </PreviewGroup>
      {businessError}
      {model && (
        <div {...stylex.props(styles.caption)}>{[provider, model].filter(Boolean).join('/')}</div>
      )}
    </div>
  );
});

GenerateImageRender.displayName = 'GenerateImageRender';

export default GenerateImageRender;
