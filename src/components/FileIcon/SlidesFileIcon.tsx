'use client';

import { cssVar } from '@lobehub/ui';
import { type CSSProperties, memo } from 'react';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

import { mimeTypeMap } from './config';

export interface SlidesFileIconProps {
  className?: string;
  size?: number;
  style?: CSSProperties;
}

/**
 * Dedicated presentation-slide badge for `.ppt` / `.pptx` files: a rounded
 * orange tile holding a landscape slide viewport, left filmstrip thumbnails,
 * and stand legs — matching the 20×20 optical bounds of `@lobehub/ui`'s
 * `FileTypeIcon` inside a 24×24 viewBox so it stays legible down to 14–18px.
 */
const SlidesFileIcon = memo<SlidesFileIconProps>(
  ({ className, size = ICON_DISPLAY_SIZE.lg, style }) => (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={size}
      style={{ flex: 'none', ...style }}
      viewBox="0 0 24 24"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect fill={mimeTypeMap.pptx} height="20" rx="4.25" width="20" x="2" y="2" />
      <rect
        fill="none"
        height="10.1"
        rx="2.1"
        stroke="#fff"
        strokeWidth="1.75"
        width="14.3"
        x="4.85"
        y="5.85"
      />
      <rect fill="#fff" height="2.15" rx="0.55" width="2.25" x="7.2" y="8.15" />
      <rect fill="#fff" height="2.15" rx="0.55" width="2.25" x="7.2" y="11.5" />
      <path
        d="M8.5 16.35V18.4M15.5 16.35V18.4"
        fill="none"
        stroke="#fff"
        strokeLinecap="round"
        strokeWidth="1.75"
      />
      <rect
        fill="none"
        height="20"
        rx="4.25"
        stroke={cssVar.colorFillSecondary}
        strokeWidth="0.5"
        width="20"
        x="2"
        y="2"
      />
    </svg>
  ),
);

SlidesFileIcon.displayName = 'SlidesFileIcon';

export default SlidesFileIcon;
