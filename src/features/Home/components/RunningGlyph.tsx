import { cssVar } from '@lobehub/ui';
import { memo } from 'react';

import RingLoadingIcon from '@/components/RingLoading';
import { ICON_SIZE } from '@/const/iconSize';

/**
 * The ring track is a translucent wash of the same warning color, so the
 * spinner reads as one glyph rather than a colored arc on a grey donut.
 */
const RING_COLOR = `color-mix(in srgb, ${cssVar.colorWarning} 45%, transparent)`;

/** One "this is executing right now" mark, shared by every home surface that shows it. */
const RunningGlyph = memo<{ size?: number | string }>(({ size = ICON_SIZE.md }) => (
  <RingLoadingIcon ringColor={RING_COLOR} size={size} style={{ color: cssVar.colorWarning }} />
));

export default RunningGlyph;
