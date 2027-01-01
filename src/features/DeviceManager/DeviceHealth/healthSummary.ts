import type { DeviceMetricSeries } from '@lobechat/types';

import { buildHealthTimeline, type HealthUsage } from './buildHealthTimeline';
import { LOAD_THRESHOLDS, peakUsageLevel, type UsageLevel, usageLevel } from './format';
import { currentUsage } from './viewState';

export type HealthSummary =
  | {
      /** Busy right now: the newest reading is fresh and high or critical. */
      kind: 'busy';
      level: Exclude<UsageLevel, 'normal'>;
      usage: HealthUsage;
    }
  | {
      /** Fine now; how often, and for how long, it was busy in the window. */
      busyMinutes: number;
      busyPeriods: number;
      kind: 'calm';
      windowHours: number;
    };

const levelOf = (usage: HealthUsage) =>
  peakUsageLevel(
    usageLevel(usage.cpuPercent),
    usageLevel(usage.memoryPercent),
    usageLevel(usage.loadPercent, LOAD_THRESHOLDS),
  );

const isBusy = (usage: HealthUsage) => {
  const level = levelOf(usage);
  return level === 'high' || level === 'critical';
};

/**
 * One line on how the machine is doing, for the overview: busy now, or calm
 * with the busy stretches of the window counted. The charts that back it live
 * on the Monitoring tab. `null` until the device has reported anything.
 */
export const summarizeHealth = (
  data: DeviceMetricSeries | undefined,
  now = Date.now(),
): HealthSummary | null => {
  if (!data || data.points.length === 0) return null;

  const fresh = currentUsage(data, now);
  if (fresh && isBusy(fresh)) {
    return { kind: 'busy', level: levelOf(fresh) as 'high' | 'critical', usage: fresh };
  }

  let busyPeriods = 0;
  let busySlots = 0;
  let previousBusy = false;
  for (const slot of buildHealthTimeline(data).slots) {
    const busy = (slot.status === 'online' || slot.status === 'offline') && isBusy(slot);
    if (busy) {
      busySlots += 1;
      if (!previousBusy) busyPeriods += 1;
    }
    previousBusy = busy;
  }

  return {
    busyMinutes: Math.round((busySlots * data.bucketMs) / 60_000),
    busyPeriods,
    kind: 'calm',
    windowHours: Math.round((data.to - data.from) / 3_600_000),
  };
};
