'use client';

import {
  ToolResult,
  ToolResultSection,
  ToolResultStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps, VideoGenerationAsset } from '@lobechat/types';
import { Button, Center } from '@lobehub/ui';
import { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import MessageVideo from '@/components/MessageVideo';
import { useClientDataSWR } from '@/libs/swr';
import { videoKeys } from '@/libs/swr/keys';
import { normalizeAsyncError } from '@/libs/swr/normalizeError';
import { generationService } from '@/services/generation';

import type {
  GeneratedVideoTask,
  GenerateVideoParams,
  GenerateVideoState,
  GetVideoGenerationStatusParams,
  GetVideoGenerationStatusState,
} from '../../types';
import { clearGenerationProgressStart, GenerationProgress } from '../components/GenerationProgress';
import { resolveGenerationDisplayState } from '../utils/resolveGenerationDisplayState';

const POLLING_INTERVAL = 3000;

const isTerminalStatus = (status?: string) => status === 'success' || status === 'error';

const getAssetUrl = (state?: GetVideoGenerationStatusState) => {
  const asset = state?.generation?.asset;
  return asset?.url || asset?.originalUrl;
};

const getPosterUrl = (state?: GetVideoGenerationStatusState) => {
  const asset = state?.generation?.asset as null | VideoGenerationAsset | undefined;
  return asset?.coverUrl || asset?.thumbnailUrl;
};

const getTaskAssetUrl = (task: GeneratedVideoTask) => task.asset?.url || task.asset?.originalUrl;

const getTaskPosterUrl = (task: GeneratedVideoTask) =>
  (task.asset as null | VideoGenerationAsset | undefined)?.coverUrl || task.asset?.thumbnailUrl;

const getErrorDetail = (state?: GetVideoGenerationStatusState) => {
  const error = state?.error;
  if (!error) return;
  const body = error.body;
  if (typeof body === 'string') return body;
  return body.detail;
};

const getTaskErrorDetail = (task: GeneratedVideoTask) => {
  const error = task.error;
  if (!error) return;
  const body = error.body;
  if (typeof body === 'string') return body;
  return body.detail;
};

const useGenerationStatus = (params: GetVideoGenerationStatusParams, enabled: boolean) => {
  const [pollingStopped, setPollingStopped] = useState(false);

  useEffect(() => {
    setPollingStopped(false);
  }, [params.asyncTaskId, params.generationId]);

  const result = useClientDataSWR<GetVideoGenerationStatusState>(
    enabled && params.asyncTaskId
      ? videoKeys.generationStatus(params.generationId, params.asyncTaskId)
      : null,
    async () => {
      const result = await generationService.getGenerationStatus(
        params.generationId,
        params.asyncTaskId,
      );
      return {
        ...result,
        asyncTaskId: params.asyncTaskId,
        generationId: params.generationId,
      };
    },
    {
      onError: () => setPollingStopped(true),
      onSuccess: () => setPollingStopped(false),
      refreshInterval: (data?: GetVideoGenerationStatusState) =>
        pollingStopped || isTerminalStatus(data?.status) ? 0 : POLLING_INTERVAL,
      shouldRetryOnError: false,
    },
  );

  const { mutate } = result;
  const retry = useCallback(() => {
    setPollingStopped(false);
    void mutate();
  }, [mutate]);

  return { ...result, retry };
};

export const GenerateVideoRender = memo<
  BuiltinRenderProps<GenerateVideoParams, GenerateVideoState>
>(({ args, pluginError, pluginState, toolCallId }) => {
  const { t } = useTranslation('plugin');
  const task = pluginState?.generation;
  const shouldFetchStatus = Boolean(task && !isTerminalStatus(task.status));
  const { data, error, isLoading, isValidating, retry } = useGenerationStatus(
    {
      asyncTaskId: task?.asyncTaskId ?? '',
      generationId: task?.generationId ?? '',
    },
    shouldFetchStatus,
  );
  const taskStatus = data?.status || task?.status;

  useEffect(() => {
    if (pluginError || isTerminalStatus(taskStatus)) clearGenerationProgressStart(toolCallId);
  }, [pluginError, taskStatus, toolCallId]);

  if (!task) return null;

  const { status, statusCheckFailed } = resolveGenerationDisplayState({
    generationStatus: taskStatus,
    isLoading,
    statusRequestError: error,
  });
  const url = getTaskAssetUrl(task) || getAssetUrl(data);
  const poster = getTaskPosterUrl(task) || getPosterUrl(data);
  const errorDetail = getTaskErrorDetail(task) || getErrorDetail(data);
  const canRetry = Boolean(error) && normalizeAsyncError(error).retryable;
  const estimatedDurationMs = pluginState.estimatedDurationMs || args?.estimatedDurationMs;
  const isGenerating = status === 'pending' || status === 'processing';

  return (
    <ToolResult>
      {url ? (
        <ToolResultSection flush maxHeight={false}>
          <MessageVideo maxHeight={560} poster={poster} src={url} />
        </ToolResultSection>
      ) : isGenerating ? (
        <ToolResultSection maxHeight={false}>
          <Center gap={8} style={{ minHeight: 160 }}>
            <GenerationProgress estimatedDurationMs={estimatedDurationMs} toolCallId={toolCallId} />
          </Center>
        </ToolResultSection>
      ) : (
        <ToolResultStatus
          title={t(`builtins.builtin-video-generation.render.status.${status}`)}
          tone={status === 'error' ? 'error' : 'waiting'}
        >
          {status === 'error' && errorDetail}
        </ToolResultStatus>
      )}
      {!url && (statusCheckFailed || canRetry) && (
        <ToolResultStatus
          title={t('builtins.builtin-video-generation.render.statusCheckFailed')}
          tone={'error'}
        >
          {canRetry && (
            <Button loading={isValidating} size={'small'} onClick={retry}>
              {t('builtins.builtin-video-generation.render.retry')}
            </Button>
          )}
        </ToolResultStatus>
      )}
    </ToolResult>
  );
});

GenerateVideoRender.displayName = 'GenerateVideoRender';

export default GenerateVideoRender;
