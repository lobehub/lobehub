'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { useAppProcessMetrics } from './appProcessMetrics';

const styles = stylex.create({
  high: { color: cssVar.colorError },
  mid: { color: cssVar.colorWarning },
  text: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '11px',
    fontFeatureSettings: "'tnum'",
    color: cssVar.colorTextTertiary,
  },
});

const toneStyle = (percent: number) => {
  if (percent >= 100) return styles.high;
  if (percent >= 50) return styles.mid;
  return null;
};

const GpuProcessWidget = memo(() => {
  const gpu = useAppProcessMetrics()?.gpu;

  if (!gpu) return null;

  return (
    <span
      {...stylex.props(styles.text, toneStyle(gpu.cpuPercent))}
      title={
        'GPU process CPU usage and resident memory — Chromium exposes no GPU utilisation figure'
      }
    >
      GPU {gpu.cpuPercent.toFixed(1)}% · {Math.round(gpu.memoryMB)}M
    </span>
  );
});

GpuProcessWidget.displayName = 'DevDockGpuProcessWidget';

export default GpuProcessWidget;
