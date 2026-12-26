'use client';

import {
  ToolResult,
  ToolResultEmpty,
  ToolResultImages,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

interface ImageOutputState {
  images?: Array<{ fileId?: string; url?: string }>;
}

export const ImageOutputRender = ({
  pluginState,
}: BuiltinRenderProps<unknown, ImageOutputState>) => {
  const { t } = useTranslation('plugin');
  const images = pluginState?.images?.filter(({ url }) => !!url) ?? [];
  if (images.length === 0)
    return (
      <ToolResult>
        <ToolResultEmpty>{t('builtins.codex.imageOutput.unavailable')}</ToolResultEmpty>
      </ToolResult>
    );

  return (
    <ToolResultImages
      alt={t('builtins.codex.apiName.image_output')}
      images={images.map(({ url }) => ({ url }))}
    />
  );
};
