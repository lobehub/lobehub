import { isDesktop } from '@lobechat/const';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import { RENDERER_HANDLED_LINK_ATTR } from '@lobechat/desktop-bridge';
import { ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { UniformSearchResult } from '@lobechat/types';
import type { MouseEvent } from 'react';
import { memo } from 'react';

import WebFavicon from '@/components/WebFavicon';
import { useGlobalStore } from '@/store/global';

const ResultRow = memo<Pick<UniformSearchResult, 'title' | 'url'>>(({ url, title }) => {
  const openInBrowserTab = useGlobalStore((s) => s.openInBrowserTab);

  // Only claim the click when it will actually be handled here. Otherwise the
  // anchor's default behavior — and the desktop preload's external-link branch —
  // opens the system browser.
  const handled = isDesktop && {
    [RENDERER_HANDLED_LINK_ATTR]: 'true',
    onClick: (event: MouseEvent) => {
      event.preventDefault();
      openInBrowserTab(url);
    },
  };

  return (
    <ToolResultRow
      icon={<WebFavicon size={ICON_SIZE.xs} title={title} url={url} />}
      linkProps={{ href: url, ...handled }}
      meta={new URL(url).hostname.replace('www.', '')}
      title={title}
    />
  );
});

ResultRow.displayName = 'SearchResultRow';

export default ResultRow;
