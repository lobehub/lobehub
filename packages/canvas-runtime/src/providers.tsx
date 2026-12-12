import { ConfigProvider } from '@lobehub/ui';
import { A2uiScope } from '@lobehub/ui/a2ui';
import { zhCn } from '@lobehub/ui/i18n';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';

import { pageLocale } from './locale';

// The canvas CSP only allows same-origin fonts, so lobe-ui's CDN webfonts would be blocked.
export const wrapCanvasTree = (children: ReactNode) => {
  const locale = pageLocale();
  return (
    <ConfigProvider
      enableCustomFonts={false}
      locale={locale}
      motion={motion}
      resources={locale === 'zh-CN' ? zhCn : undefined}
    >
      <A2uiScope>{children}</A2uiScope>
    </ConfigProvider>
  );
};
