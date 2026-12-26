'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { WebBrowsingApiName } from '../../../types';

interface FetchImageArgs {
  url?: string;
  urls?: string[];
}

export const FetchImageInspector = memo<BuiltinInspectorProps<FetchImageArgs>>(
  ({ apiName, args, partialArgs, isArgumentsStreaming }) => {
    const { t } = useTranslation('plugin');
    const isMulti = apiName === WebBrowsingApiName.fetchMultiImage;
    const url = args?.url || partialArgs?.url;
    const urls = args?.urls || partialArgs?.urls;
    const subject = isMulti
      ? urls?.length
        ? `${urls.length} images`
        : undefined
      : url?.replace(/^https?:\/\//i, '');

    return (
      <InspectorRow
        active={isArgumentsStreaming}
        subject={subject}
        title={t(
          isMulti
            ? 'builtins.lobe-web-browsing.apiName.fetchMultiImage'
            : 'builtins.lobe-web-browsing.apiName.fetchSingleImage',
        )}
      />
    );
  },
);

FetchImageInspector.displayName = 'FetchImageInspector';

export default FetchImageInspector;
