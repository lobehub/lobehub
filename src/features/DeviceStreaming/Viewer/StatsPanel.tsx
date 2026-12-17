import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import type { ViewerStats } from './client/ViewerClient';

const styles = stylex.create({
  panel: {
    pointerEvents: 'none',
    position: 'absolute',
    insetBlockEnd: '8px',
    insetInlineStart: '8px',
    zIndex: 3,
    maxWidth: 'calc(100% - 16px)',
    paddingBlock: '6px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '11px',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: '16px',
    color: cssVar.colorText,
    whiteSpace: 'pre-wrap',
    // Over any picture, light or dark: the theme's text on a nearly opaque surface of the theme.
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgElevated} 88%, transparent)`,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowTertiary,
  },
});

const ms = (value: number) => `${value.toFixed(1)}ms`;

/**
 * Developer numbers for the stream, one line per stage: decode on this side, the network, the
 * publisher's encoder (loopback only), sound and the tap probe.
 */
const StatsPanel = memo<{ stats: ViewerStats }>(({ stats }) => {
  const { audio, publisher } = stats;
  const lines = [
    `${stats.codec ?? '--'} · ${stats.fps} fps · decode ${ms(stats.decodeMs)} · host→view ${stats.hostToViewerMs}ms`,
    stats.rttMs === undefined ? '' : `net ${ms(stats.rttMs)} · received ${stats.received ?? 0}`,
    publisher
      ? `encode ${ms(publisher.encodeP50Ms)} · ${(publisher.bitrate / 1e6).toFixed(1)} Mbps · captured ${publisher.captured} (dropped enc ${publisher.encoderDropped} / queue ${publisher.queueDropped}) · sent ${publisher.sent} · PLI ${publisher.keyframeRequests} · audio ${publisher.audioSent}`
      : '',
    audio
      ? `sound · played ${audio.played}/s · dropped ${audio.dropped} · ${Number.isFinite(audio.levelDb) ? `${audio.levelDb.toFixed(1)} dBFS` : 'silent'}`
      : '',
    stats.probe,
    stats.hostError ?? '',
  ].filter(Boolean);

  return (
    <div data-testid={'stream-stats'} {...stylex.props(styles.panel)}>
      {lines.join('\n')}
    </div>
  );
});

StatsPanel.displayName = 'StreamStatsPanel';

export default StatsPanel;
