'use client';

import { ModelParameters } from '@lobechat/shared-tool-ui/renders';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { GetVideoModelParametersParams, GetVideoModelParametersState } from '../../types';
import { formatDuration } from '../utils/formatDuration';

export const GetVideoModelParametersRender = memo<
  BuiltinRenderProps<GetVideoModelParametersParams, GetVideoModelParametersState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');
  if (!pluginState) return null;

  return (
    <ModelParameters
      empty={t('builtins.builtin-video-generation.render.parameterList.empty')}
      parameters={pluginState.parameters}
      facts={[
        {
          label: t('builtins.builtin-video-generation.render.usualDuration'),
          value:
            typeof pluginState.avgLatencyMs === 'number' &&
            formatDuration(pluginState.avgLatencyMs),
        },
      ]}
    />
  );
});

GetVideoModelParametersRender.displayName = 'GetVideoModelParametersRender';

export default GetVideoModelParametersRender;
