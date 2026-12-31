'use client';

import type { BuiltinPlaceholderProps } from '@lobechat/types';
import { memo } from 'react';

import PageContent from '../Render/PageContent';

const CrawlSinglePage = memo<BuiltinPlaceholderProps<{ url: string }>>(({ args }) => (
  <PageContent urls={args?.url ? [args.url] : undefined} />
));

CrawlSinglePage.displayName = 'CrawlSinglePagePlaceholder';

export default CrawlSinglePage;
