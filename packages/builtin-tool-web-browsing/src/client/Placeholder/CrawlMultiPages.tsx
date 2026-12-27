'use client';

import type { BuiltinPlaceholderProps } from '@lobechat/types';
import { memo } from 'react';

import PageContent from '../Render/PageContent';

const CrawlMultiPages = memo<BuiltinPlaceholderProps<{ urls: string[] }>>(({ args }) => (
  <PageContent urls={args?.urls} />
));

CrawlMultiPages.displayName = 'CrawlMultiPagesPlaceholder';

export default CrawlMultiPages;
