'use client';

import { Icon } from '@lobehub/ui';
import { Image, Video } from '@lobehub/ui/mdx';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ImageIcon, VideoIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { type ExternalMediaProperties } from './rehypeExternalMedia';

const styles = stylex.create({
  label: {
    overflow: 'hidden',
    maxWidth: '320px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  load: {
    flexShrink: 0,
    color: cssVar.colorPrimary,
  },
  placeholder: {
    cursor: 'pointer',
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'center',
    maxWidth: '100%',
    marginBlock: '2px',
    paddingBlock: '4px',
    paddingInline: '8px',
    borderColor: cssVar.colorBorderSecondary,
    borderStyle: 'dashed',
    borderWidth: '1px',
    borderRadius: '6px',
    fontFamily: 'inherit',
    fontSize: '0.875em',
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,
    verticalAlign: 'middle',
    backgroundColor: { 'default': cssVar.colorFillQuaternary, ':hover': cssVar.colorFillTertiary },
    transition: 'background 0.15s',
  },
});

const getHost = (src?: string) => {
  if (!src) return;

  try {
    return new URL(src, globalThis.location?.href).host || undefined;
  } catch {
    return;
  }
};

interface ExternalMediaRenderProps {
  node?: { properties?: ExternalMediaProperties };
}

/**
 * An image or video from an address outside this deployment. Nothing is fetched until the
 * reader clicks to load it; the placeholder names the site it comes from.
 */
const ExternalMediaRender = memo<ExternalMediaRenderProps>(({ node }) => {
  const { t } = useTranslation('chat');
  const [loaded, setLoaded] = useState(false);

  const { alt, height, kind = 'image', poster, src, title, width } = node?.properties || {};

  if (loaded && src) {
    if (kind === 'video')
      return <Video controls height={height} poster={poster} src={src} width={width} />;

    return <Image alt={alt} height={height} src={src} title={title} width={width} />;
  }

  const host = getHost(src);
  const label = alt || title || host;

  return (
    <button
      {...stylex.props(styles.placeholder)}
      aria-label={t('markdown.externalMedia.loadAria', { host: host ?? '' })}
      title={src}
      type="button"
      onClick={() => setLoaded(true)}
    >
      <Icon icon={kind === 'video' ? VideoIcon : ImageIcon} />
      {label && <span {...stylex.props(styles.label)}>{label}</span>}
      <span {...stylex.props(styles.load)}>
        {kind === 'video'
          ? t('markdown.externalMedia.loadVideo')
          : t('markdown.externalMedia.loadImage')}
      </span>
    </button>
  );
});

ExternalMediaRender.displayName = 'ExternalMediaRender';

export default ExternalMediaRender;
