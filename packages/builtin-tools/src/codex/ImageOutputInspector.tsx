'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { useTranslation } from 'react-i18next';

export const ImageOutputInspector = () => {
  const { t } = useTranslation('plugin');
  return <InspectorRow title={t('builtins.codex.apiName.image_output')} />;
};
