import { isDesktop } from '@lobechat/const';
import { RENDERER_HANDLED_LINK_ATTR } from '@lobechat/desktop-bridge';
import type { UniformSearchResult } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { MouseEvent } from 'react';
import { memo, useMemo, useState } from 'react';

import WebFavicon from '@/components/WebFavicon';
import { useGlobalStore } from '@/store/global';

import TitleExtra from './TitleExtra';
import Video from './Video';

const styles = stylex.create({
  container: {
    display: 'flex',
    flex: '1',
    padding: '8px',
    borderRadius: '8px',
    color: 'initial',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  desc: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '2',
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
  },
  title: { fontSize: '16px', color: cssVar.colorLink },
  url: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '1',
    color: cssVar.colorTextDescription,
    textOverflow: 'ellipsis',
  },
  thumbnail: {
    display: 'block',
    width: '48px',
    height: '48px',
    borderRadius: '8px',
    objectFit: 'cover',
    flexShrink: 0,
  },
});

interface SearchResultProps extends UniformSearchResult {
  highlight?: boolean;
}

const getImageSources = (thumbnail?: string, imgSrc?: string) => {
  const sources: string[] = [];
  if (thumbnail) sources.push(thumbnail);
  if (imgSrc && imgSrc !== thumbnail) sources.push(imgSrc);
  return sources;
};

const ImageThumbnail = memo<{
  imgSrc?: string;
  thumbnail?: string;
  title: string;
  url: string;
}>(({ imgSrc, thumbnail, title, url }) => {
  const sources = useMemo(() => getImageSources(thumbnail, imgSrc), [thumbnail, imgSrc]);
  const [failedSources, setFailedSources] = useState<string[]>([]);
  const currentSrc = sources.find((src) => !failedSources.includes(src));

  if (!currentSrc) return <WebFavicon title={title} url={url} />;

  return (
    <img
      alt={title}
      className={stylex.props(styles.thumbnail).className}
      src={currentSrc}
      onError={() => {
        setFailedSources((prev) => (prev.includes(currentSrc) ? prev : [...prev, currentSrc]));
      }}
    />
  );
});

const SearchItem = memo<SearchResultProps>((props) => {
  const { content, url, score, engines, title, category, thumbnail, imgSrc } = props;
  const openInBrowserTab = useGlobalStore((s) => s.openInBrowserTab);
  const showThumbnail = category === 'images' && Boolean(thumbnail || imgSrc);

  // Only claim the click when this onClick will actually handle it. Otherwise the
  // anchor's default behavior — and the desktop preload's external-link branch —
  // opens the system browser.
  const handlesClick = isDesktop && !!url;

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!handlesClick) return;

    event.preventDefault();
    openInBrowserTab(url!);
  };

  if (category === 'videos') return <Video {...props} />;

  return (
    <a
      {...(handlesClick ? { [RENDERER_HANDLED_LINK_ATTR]: 'true' } : {})}
      {...stylex.props(styles.container)}
      href={url!}
      rel="noreferrer"
      target={'_blank'}
      onClick={handleClick}
    >
      <Flexbox distribution={'space-between'} flex={1} gap={8} padding={12}>
        <Flexbox gap={8}>
          <Flexbox horizontal align={'center'} distribution={'space-between'}>
            <Flexbox horizontal align={'center'} gap={8}>
              {showThumbnail ? (
                <ImageThumbnail imgSrc={imgSrc} thumbnail={thumbnail} title={title} url={url} />
              ) : (
                <WebFavicon title={title} url={url} />
              )}
              <Flexbox className={stylex.props(styles.title).className}>{title}</Flexbox>
            </Flexbox>
            <TitleExtra
              category={category}
              engines={engines}
              highlight={props.highlight}
              score={score}
            />
          </Flexbox>
          <Text className={stylex.props(styles.url).className} type={'secondary'}>
            {url}
          </Text>
          <Flexbox className={stylex.props(styles.desc).className}>{content}</Flexbox>
        </Flexbox>
      </Flexbox>
    </a>
  );
});

export default SearchItem;
