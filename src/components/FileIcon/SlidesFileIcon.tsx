'use client';

import { cssVar } from '@lobehub/ui';
import { type CSSProperties, memo } from 'react';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

export interface SlidesFileIconProps {
  className?: string;
  size?: number;
  style?: CSSProperties;
}

/**
 * Lobe Design presentation-slide tile for `.ppt` / `.pptx` files.
 *
 * Built on the full `36×36` (`rx=8`, matching `cssVar.borderRadius`) Work card
 * icon tile using `cssVar.volcano` and `cssVar.colorWhite`: a stacked 16:9 slide
 * deck echoing the LobeHub Slides loading layout (accent rule, text lines, and
 * ascending chart bars). Fills the whole 36×36 slot on Work cards without a
 * nested gray box, and scales cleanly down to 14–16px inline file icons.
 */
const SlidesFileIcon = memo<SlidesFileIconProps>(
  ({ className, size = ICON_DISPLAY_SIZE.lg, style }) => (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={size}
      style={{ flex: 'none', ...style }}
      viewBox="0 0 36 36"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect fill={cssVar.volcano} height="36" rx="8" width="36" x="0" y="0" />
      <rect
        fill={cssVar.colorWhite}
        fillOpacity="0.42"
        height="3.2"
        rx="1.6"
        width="18"
        x="9"
        y="8"
      />
      <rect fill={cssVar.colorWhite} height="15.5" rx="3" width="23" x="6.5" y="12.5" />
      <rect fill={cssVar.volcano} height="2" rx="1" width="7" x="9.5" y="15.8" />
      <rect
        fill={cssVar.volcano}
        fillOpacity="0.32"
        height="1.8"
        rx="0.9"
        width="8.5"
        x="9.5"
        y="19.5"
      />
      <rect
        fill={cssVar.volcano}
        fillOpacity="0.22"
        height="1.8"
        rx="0.9"
        width="5.5"
        x="9.5"
        y="22.8"
      />
      <rect
        fill={cssVar.volcano}
        fillOpacity="0.32"
        height="5"
        rx="0.8"
        width="2.7"
        x="20"
        y="19.6"
      />
      <rect
        fill={cssVar.volcano}
        fillOpacity="0.65"
        height="8.6"
        rx="0.8"
        width="2.7"
        x="23.8"
        y="16"
      />
      <rect
        fill="none"
        height="35"
        rx="7.5"
        stroke={cssVar.colorFillSecondary}
        strokeWidth="1"
        width="35"
        x="0.5"
        y="0.5"
      />
    </svg>
  ),
);

SlidesFileIcon.displayName = 'SlidesFileIcon';

export default SlidesFileIcon;
