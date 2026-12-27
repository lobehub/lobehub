'use client';

import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox, Image, PreviewGroup, Text } from '@lobehub/ui';
import { memo, useMemo } from 'react';

const IMAGE_MAX_HEIGHT = 240;

interface FetchImageArgs {
  url?: string;
  urls?: string[];
}

interface FetchImageState {
  images?: Array<{
    fileId?: string;
    mediaType?: string;
    url?: string;
  }>;
}

const FetchImage = memo<BuiltinRenderProps<FetchImageArgs, FetchImageState>>(
  ({ content, pluginState }) => {
    const images = useMemo(
      () =>
        Array.isArray(pluginState?.images)
          ? pluginState.images.filter(
              (image) => typeof image?.url === 'string' && image.url.length > 0,
            )
          : [],
      [pluginState?.images],
    );

    if (images.length === 0) {
      if (!content) return null;
      return <Text style={{ whiteSpace: 'pre-wrap' }}>{content}</Text>;
    }

    return (
      <PreviewGroup>
        <Flexbox horizontal gap={8} style={{ flexWrap: 'wrap' }}>
          {images.map((image, index) => (
            <Image
              alt={image.mediaType || `image-${index + 1}`}
              key={image.fileId || image.url || index}
              maxHeight={IMAGE_MAX_HEIGHT}
              src={image.url}
              style={{ borderRadius: 8 }}
            />
          ))}
        </Flexbox>
      </PreviewGroup>
    );
  },
);

FetchImage.displayName = 'WebBrowsingFetchImage';

export default FetchImage;
