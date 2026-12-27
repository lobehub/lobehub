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
    const rawUrl = args?.url || partialArgs?.url;
    const rawUrls = args?.urls || partialArgs?.urls;
    const url = typeof rawUrl === 'string' ? rawUrl : undefined;
    const urls = Array.isArray(rawUrls)
      ? rawUrls.filter((item): item is string => typeof item === 'string')
      : undefined;
    const subject = isMulti
      ? urls && urls.length > 0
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
