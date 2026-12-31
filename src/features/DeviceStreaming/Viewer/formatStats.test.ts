import { describe, expect, it } from 'vitest';

import { formatStats } from './formatStats';

describe('formatStats', () => {
  it('shows resolution, frame rate, received and target bitrate and the path of a real session', () => {
    expect(
      formatStats({
        codec: 'hvc1.1.6.L153.B0',
        decodeMs: 1.64,
        encoder: { bitrate: 40_000_000, link: 'lan' },
        fps: 60,
        hostToViewerMs: 0,
        probe: '',
        receivedBps: 38_250_000,
        received: 1200,
        resolution: { height: 2160, width: 3840 },
        rttMs: 2.46,
      }).slice(0, 2),
    ).toEqual([
      'hvc1.1.6.L153.B0 · 3840×2160 · 60 fps · 38.3 / 40.0 Mbps · LAN',
      'decode 1.6ms · host→view 0ms · net 2.5ms · received 1200',
    ]);
  });

  it('leaves out what is not known yet', () => {
    expect(formatStats({ decodeMs: 0, fps: 0, hostToViewerMs: 0, probe: '' })).toEqual([
      '-- · 0 fps · decode 0.0ms · host→view 0ms',
    ]);
  });
});
