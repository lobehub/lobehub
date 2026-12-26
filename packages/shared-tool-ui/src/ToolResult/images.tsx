'use client';

import { Flexbox, Image, type ImageProps, PreviewGroup } from '@lobehub/ui';
import { memo } from 'react';

export const TOOL_RESULT_IMAGE_MAX_HEIGHT = 600;

export interface ToolResultImagesProps {
  /** Alternative text for images that bring none. */
  alt: string;
  images: (Pick<ImageProps, 'alt' | 'height' | 'styles' | 'width'> & { url?: string })[];
}

/**
 * Pictures a call produced or read. The one result that goes without a
 * `ToolResult`: a picture already has an edge. Clicking one opens the preview.
 */
export const ToolResultImages = memo<ToolResultImagesProps>(({ alt, images }) => (
  <PreviewGroup>
    <Flexbox horizontal align={'flex-start'} gap={8} wrap={'wrap'}>
      {images.map(({ alt: ownAlt, url, ...rest }, index) => (
        <Image
          {...rest}
          alt={ownAlt || alt}
          key={url || index}
          maxHeight={TOOL_RESULT_IMAGE_MAX_HEIGHT}
          objectFit={'contain'}
          src={url}
          style={{ maxWidth: '100%' }}
          variant={'outlined'}
        />
      ))}
    </Flexbox>
  </PreviewGroup>
));

ToolResultImages.displayName = 'ToolResultImages';
