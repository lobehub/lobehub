'use client';

import { ToolResultImages } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { BrowserScreenshotState } from '../../types';
import { resolveScreenshotSrc } from './screenshotSrc';

/** Screenshot: render the capture inline for the user. */
const Screenshot = memo<BuiltinRenderProps<unknown, BrowserScreenshotState, string>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');
    const src = resolveScreenshotSrc(pluginState);
    if (!src) return null;

    return (
      <ToolResultImages
        alt={t('builtins.builtin-browser.apiName.screenshot')}
        images={[{ url: src }]}
      />
    );
  },
);

Screenshot.displayName = 'BrowserScreenshot';

export default Screenshot;
