import { type ImageProps } from '@lobehub/ui';
import { ActionIcon, Image } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleAlert, Trash } from 'lucide-react';
import { type CSSProperties } from 'react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { usePlatform } from '@/hooks/usePlatform';
import { sx } from '@/styles/sx';
import { thumbhashToDataUrl } from '@/utils/client/imageThumbhash';

import { getImageOverlay } from './overlay';
import ProgressRing from './ProgressRing';
import { MIN_IMAGE_SIZE } from './style';
import { useImageSource } from './useImageSource';

const styles = stylex.create({
  deleteButton: {
    color: '#fff',
    backgroundColor: { 'default': cssVar.colorBgMask, ':hover': cssVar.colorError },
    backgroundImage: { 'default': 'none', ':hover': 'none' },
  },
  editableImage: {
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    boxShadow: `0 0 0 1px ${cssVar.colorFill} inset`,
  },
  failed: {
    color: cssVar.colorError,
    backgroundColor: cssVar.colorBgContainer,
    borderRadius: '50%',
    display: 'inline-flex',
  },
  frame: { position: 'relative' },
  image: { marginBlock: '0' },
  overlay: {
    pointerEvents: 'none',
    position: 'absolute',
    zIndex: 1,
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: cssVar.borderRadius,
    backgroundPosition: 'center',
    backgroundSize: 'cover',
    transitionDuration: '0.3s',
    transitionProperty: 'opacity',
    transitionTimingFunction: 'ease-out',
  },
  overlayHidden: { opacity: 0 },
});

interface ImageItemProps {
  alt?: string;
  alwaysShowClose?: boolean;
  className?: string;
  editable?: boolean;
  height?: number;
  loading?: boolean;
  onClick?: () => void;
  /** The picture failed to load, such as when its signed URL expired. */
  onError?: () => void;
  onRemove?: () => void;
  preview?: ImageProps['preview'];
  ratio?: number;
  style?: CSSProperties;
  /** Base64 ThumbHash painted, blurred, until the image loads. */
  thumbhash?: string;
  /** The image's upload failed; the message offers the retry. */
  uploadFailed?: boolean;
  /** Upload percent while the image is still being uploaded. */
  uploadProgress?: number;
  url?: string;
  width?: number;
}

const ImageItem = memo<ImageItemProps>(
  ({
    className,
    style,
    editable,
    alt,
    onError,
    onRemove,
    url,
    loading,
    alwaysShowClose,
    preview,
    ratio,
    width,
    height,
    thumbhash,
    uploadFailed,
    uploadProgress,
  }) => {
    const { t } = useTranslation('chat');
    const IMAGE_SIZE = editable ? MIN_IMAGE_SIZE : '100%';
    const { isSafari } = usePlatform();
    const aspectRatio =
      ratio && ratio > 0
        ? ratio
        : width && width > 0 && height && height > 0
          ? width / height
          : undefined;
    /**
     * A message bubble is as wide as its content, and an image that has not loaded yet has no
     * width, so the box would show as a small grey strip and then jump to the image's size.
     * The known intrinsic width sizes it up front (the grid still caps it), and the ratio on the
     * `<img>` itself gives it that box while loading. Inside a grid the width is also capped by
     * the cell's height cap times the ratio, so a tall image stays whole instead of being
     * cropped to a square. Editable thumbnails keep their fixed square.
     */
    const placeholderWidth =
      !editable && aspectRatio && width && width > 0
        ? `min(${width}px, calc(var(--galley-grid-cell-max, ${width / aspectRatio}px) * ${aspectRatio}))`
        : undefined;

    // Editable thumbnails (the composer) load local copies: no placeholder, ring or download.
    const measured = !editable;
    const { progress: downloadProgress, src } = useImageSource({
      height: measured ? height : undefined,
      url: measured ? url : undefined,
      width: measured ? width : undefined,
    });
    const [loadedSrc, setLoadedSrc] = useState<string>();
    const placeholder = useMemo(
      () => (measured && thumbhash ? thumbhashToDataUrl(thumbhash) : undefined),
      [measured, thumbhash],
    );
    const overlay = getImageOverlay({
      downloadProgress,
      hasPlaceholder: !!placeholder,
      loaded: !!src && loadedSrc === src,
      uploadFailed,
      uploadProgress,
    });
    const hasOverlay =
      measured &&
      (!!placeholder ||
        downloadProgress !== undefined ||
        uploadProgress !== undefined ||
        !!uploadFailed);

    const frameStyle: CSSProperties = {
      aspectRatio,
      height: aspectRatio || isSafari ? 'auto' : '100%',
      // the grid's min-height and row stretch would push wide images past their ratio, leaving a blank strip
      alignSelf: aspectRatio ? 'start' : undefined,
      minHeight: aspectRatio ? 'auto' : undefined,
      ...(placeholderWidth ? { maxWidth: '100%', width: placeholderWidth } : { width: '100%' }),
      ...style,
    };

    const image = (
      <Image
        alt={alt || ''}
        alwaysShowActions={alwaysShowClose}
        height={isSafari ? 'auto' : '100%'}
        isLoading={loading}
        preview={preview}
        size={IMAGE_SIZE}
        src={editable ? url : src}
        style={editable ? frameStyle : { height: '100%', width: '100%' }}
        styles={placeholderWidth ? { image: { aspectRatio } } : undefined}
        actions={
          editable && (
            <ActionIcon
              glass
              className={stylex.props(styles.deleteButton).className}
              icon={Trash}
              size={'small'}
              onClick={(e) => {
                e.stopPropagation();
                onRemove?.();
              }}
            />
          )
        }
        classNames={{
          wrapper: sx(styles.image, editable && styles.editableImage, className).className,
        }}
        onLoad={() => setLoadedSrc(src)}
        onError={() => {
          setLoadedSrc(src);
          onError?.();
        }}
      />
    );

    if (editable) return image;

    return (
      <div {...sx(styles.frame, frameStyle)}>
        {image}
        {hasOverlay && (
          <div
            aria-hidden={!overlay.visible}
            {...sx(styles.overlay, !overlay.visible && styles.overlayHidden, {
              backgroundImage:
                overlay.showPlaceholder && placeholder ? `url(${placeholder})` : undefined,
            })}
          >
            {overlay.failed ? (
              <span
                aria-label={t('upload.preview.status.error')}
                role={'img'}
                {...stylex.props(styles.failed)}
              >
                <CircleAlert size={ICON_SIZE.xxl} />
              </span>
            ) : (
              overlay.ringPercent !== undefined && (
                <ProgressRing
                  percent={overlay.ringPercent}
                  showPercent={uploadProgress !== undefined}
                  label={
                    uploadProgress === undefined
                      ? t('messageImage.loading')
                      : t('upload.preview.status.uploading')
                  }
                />
              )
            )}
          </div>
        )}
      </div>
    );
  },
);

export default ImageItem;
