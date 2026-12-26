import { isDesktop } from '@lobechat/const';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import { RENDERER_HANDLED_LINK_ATTR } from '@lobechat/desktop-bridge';
import { ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { UniformSearchResult } from '@lobechat/types';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ImageOffIcon } from 'lucide-react';
import type { MouseEvent } from 'react';
import { memo, useMemo, useState } from 'react';

import WebFavicon from '@/components/WebFavicon';
import { useGlobalStore } from '@/store/global';

const styles = stylex.create({
  thumbnail: {
    overflow: 'hidden',
    position: 'relative',
    width: '36px',
    height: '36px',
    borderRadius: '6px',
    backgroundColor: cssVar.colorFillTertiary,
    flexShrink: 0,
  },
  image: {
    display: 'block',
    width: '100%',
    height: '100%',
    objectFit: 'cover',
  },
  fallback: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '36px',
    height: '36px',
    borderRadius: '6px',
    backgroundColor: cssVar.colorFillSecondary,
    color: cssVar.colorTextQuaternary,
    flexShrink: 0,
  },
});

const getHostname = (url?: string): string => {
  if (!url) return '';

  try {
    return new URL(url).hostname.replace('www.', '');
  } catch {
    return '';
  }
};

const getImageSources = (thumbnail?: string, imgSrc?: string) => {
  const sources: string[] = [];

  if (thumbnail) sources.push(thumbnail);
  if (imgSrc && imgSrc !== thumbnail) sources.push(imgSrc);

  return sources;
};

const ResultThumbnail = memo<{ imgSrc?: string; thumbnail?: string; title: string }>(
  ({ imgSrc, thumbnail, title }) => {
    const sources = useMemo(() => getImageSources(thumbnail, imgSrc), [thumbnail, imgSrc]);
    const [failedSources, setFailedSources] = useState<string[]>([]);
    const currentSrc = sources.find((src) => !failedSources.includes(src));

    if (!currentSrc) {
      return (
        <span
          aria-label={title}
          className={stylex.props(styles.fallback).className}
          data-testid={'search-result-image-placeholder'}
          role={'img'}
        >
          <ImageOffIcon aria-hidden size={ICON_SIZE.lg} strokeWidth={1.5} />
        </span>
      );
    }

    return (
      <span
        className={stylex.props(styles.thumbnail).className}
        data-testid={'search-result-image'}
      >
        <img
          alt={title}
          className={stylex.props(styles.image).className}
          src={currentSrc}
          onError={() => {
            setFailedSources((prev) => [...prev, currentSrc]);
          }}
        />
      </span>
    );
  },
);

ResultThumbnail.displayName = 'SearchResultThumbnail';

type ResultRowProps = Pick<
  UniformSearchResult,
  'category' | 'imageAlt' | 'imgSrc' | 'thumbnail' | 'title' | 'url'
>;

const ResultRow = memo<ResultRowProps>(({ category, imageAlt, imgSrc, thumbnail, title, url }) => {
  const openInBrowserTab = useGlobalStore((s) => s.openInBrowserTab);
  const host = getHostname(url);
  const showThumbnail = category === 'images' || Boolean(thumbnail);
  const displayTitle = imageAlt || title;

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
      linkProps={{ href: url, ...handled }}
      meta={host}
      title={displayTitle}
      icon={
        showThumbnail ? (
          <ResultThumbnail imgSrc={imgSrc} thumbnail={thumbnail} title={displayTitle} />
        ) : (
          <WebFavicon size={ICON_SIZE.xs} title={title} url={url} />
        )
      }
    />
  );
});

ResultRow.displayName = 'SearchResultRow';

export default ResultRow;
