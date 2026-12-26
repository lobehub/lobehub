'use client';

import { ModelParameters } from '@lobechat/shared-tool-ui/renders';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { GetImageModelParametersParams, GetImageModelParametersState } from '../../types';

export const GetImageModelParametersRender = memo<
  BuiltinRenderProps<GetImageModelParametersParams, GetImageModelParametersState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');
  if (!pluginState) return null;

  return (
    <ModelParameters
      empty={t('builtins.lobe-image-generation.render.parameterList.empty')}
      parameters={pluginState.parameters}
    />
  );
});

GetImageModelParametersRender.displayName = 'GetImageModelParametersRender';

export default GetImageModelParametersRender;
