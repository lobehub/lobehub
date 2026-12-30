import type { StatsReport } from '@lobechat/electron-client-ipc/streaming';

import { Unwrapper } from '../rtp/sequence';

const RTP_TICKS_PER_MS = 90;

/**
 * Aggregates what the viewer receives into the reports the publisher's rate control reads. The delay
 * gradient compares the mean of (arrival − send time) between consecutive intervals; the clocks of
 * the two machines never need to agree because their offset cancels out.
 */
export class ReceiveStats {
  private readonly timestamps = new Unwrapper(32);
  private packets = 0;
  private bytes = 0;
  private lost = 0;
  private delaySum = 0;
  private delayCount = 0;
  private previousMeanDelay?: number;
  private lastReportMs?: number;

  onPacket(bytes: number) {
    this.packets++;
    this.bytes += bytes;
  }

  onFrame(rtpTimestamp: number, arrivalMs: number) {
    this.delaySum += arrivalMs - this.timestamps.unwrap(rtpTimestamp) / RTP_TICKS_PER_MS;
    this.delayCount++;
  }

  addLost(count: number) {
    this.lost += count;
  }

  report(nowMs: number): StatsReport {
    const meanDelay = this.delayCount > 0 ? this.delaySum / this.delayCount : undefined;
    const delayGradientMs =
      meanDelay !== undefined && this.previousMeanDelay !== undefined
        ? meanDelay - this.previousMeanDelay
        : 0;
    if (meanDelay !== undefined) this.previousMeanDelay = meanDelay;

    const report: StatsReport = {
      delayGradientMs,
      intervalMs: Math.max(1, nowMs - (this.lastReportMs ?? nowMs - 100)),
      lost: this.lost,
      receivedBytes: this.bytes,
      receivedPackets: this.packets,
      t: 'rx',
    };
    this.lastReportMs = nowMs;
    this.packets = this.bytes = this.lost = this.delaySum = this.delayCount = 0;
    return report;
  }
}
