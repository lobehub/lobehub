'use client';

import {
  ToolResult,
  ToolResultSection,
  ToolResultStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps, VideoGenerationAsset } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import MessageVideo from '@/components/MessageVideo';

import type { GetVideoGenerationStatusParams, GetVideoGenerationStatusState } from '../../types';

export const GetVideoGenerationStatusRender = memo<
  BuiltinRenderProps<GetVideoGenerationStatusParams, GetVideoGenerationStatusState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');
  if (!pluginState) return null;

  const asset = pluginState.generation?.asset as null | VideoGenerationAsset | undefined;
  const url = asset?.url || asset?.originalUrl;

  return (
    <ToolResult>
      {url ? (
        <ToolResultSection flush maxHeight={false}>
          <MessageVideo maxHeight={560} poster={asset?.coverUrl || asset?.thumbnailUrl} src={url} />
        </ToolResultSection>
      ) : (
        <ToolResultStatus
          title={t(`builtins.builtin-video-generation.render.status.${pluginState.status}`)}
          tone={pluginState.status === 'error' ? 'error' : 'waiting'}
        />
      )}
    </ToolResult>
  );
});

GetVideoGenerationStatusRender.displayName = 'GetVideoGenerationStatusRender';

export default GetVideoGenerationStatusRender;
