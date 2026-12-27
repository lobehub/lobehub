import type { ViewerStats } from './client/ViewerClient';

const LINK_LABEL = { direct: 'P2P', lan: 'LAN', relay: 'relay' } as const;

const ms = (value: number) => `${value.toFixed(1)}ms`;
const mbps = (bitsPerSecond: number) => (bitsPerSecond / 1e6).toFixed(1);

export const formatStats = (stats: ViewerStats): string[] => {
  const { audio, encoder, publisher, resolution } = stats;
  const bitrate =
    stats.receivedBps === undefined
      ? ''
      : encoder
        ? `${mbps(stats.receivedBps)} / ${mbps(encoder.bitrate)} Mbps`
        : `${mbps(stats.receivedBps)} Mbps`;
  const picture = [
    stats.codec ?? '--',
    resolution && `${resolution.width}×${resolution.height}`,
    `${stats.fps} fps`,
    bitrate,
    encoder?.link && LINK_LABEL[encoder.link],
  ];
  const latency = [
    `decode ${ms(stats.decodeMs)}`,
    `host→view ${stats.hostToViewerMs}ms`,
    stats.rttMs !== undefined && `net ${ms(stats.rttMs)}`,
    stats.rttMs !== undefined && `received ${stats.received ?? 0}`,
  ];
  return [
    [...picture, ...(stats.rttMs === undefined ? latency : [])].filter(Boolean).join(' · '),
    stats.rttMs === undefined ? '' : latency.filter(Boolean).join(' · '),
    publisher
      ? `encode ${ms(publisher.encodeP50Ms)} · ${mbps(publisher.bitrate)} Mbps · captured ${publisher.captured} (dropped enc ${publisher.encoderDropped} / queue ${publisher.queueDropped}) · sent ${publisher.sent} · PLI ${publisher.keyframeRequests} · audio ${publisher.audioSent}`
      : '',
    audio
      ? `sound · played ${audio.played}/s · dropped ${audio.dropped} · ${Number.isFinite(audio.levelDb) ? `${audio.levelDb.toFixed(1)} dBFS` : 'silent'}`
      : '',
    stats.probe,
    stats.hostError ?? '',
  ].filter(Boolean);
};
