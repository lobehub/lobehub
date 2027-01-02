import * as stylex from '@stylexjs/stylex';

/** `DeviceList` rows: a row after another row draws the divider. */
export const deviceListRowMarker = stylex.defineMarker();

/** `DeviceOverview` info rows: a row after another row draws the divider. */
export const overviewRowMarker = stylex.defineMarker();

/** `DeviceDetailSkeleton` rows, the same divider as `overviewRowMarker`. */
export const skeletonDetailRowMarker = stylex.defineMarker();
