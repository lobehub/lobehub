import { parseCronWeekdays } from '@lobechat/utils/cronEval';
import { type Dayjs } from 'dayjs';

export type ScheduleType = 'daily' | 'hourly' | 'weekly';

export const SCHEDULE_TYPE_OPTIONS = [
  { label: 'taskSchedule.scheduleType.daily', value: 'daily' },
  { label: 'taskSchedule.scheduleType.hourly', value: 'hourly' },
  { label: 'taskSchedule.scheduleType.weekly', value: 'weekly' },
] as const;

export interface TimezoneOption {
  label: string;
  offset: string;
  value: string;
}

/**
 * Zones pinned to the top of the picker, with a friendlier label than the raw
 * IANA id. Only the ordering and the label are curated; the offset is always
 * read from `Intl`, so it cannot drift from what the dispatcher will do.
 */
const PINNED_TIMEZONES: { label: string; value: string }[] = [
  { label: 'UTC', value: 'UTC' },

  // Americas
  { label: 'America/New York', value: 'America/New_York' },
  { label: 'America/Chicago', value: 'America/Chicago' },
  { label: 'America/Denver', value: 'America/Denver' },
  { label: 'America/Los Angeles', value: 'America/Los_Angeles' },
  { label: 'America/Toronto', value: 'America/Toronto' },
  { label: 'America/Vancouver', value: 'America/Vancouver' },
  { label: 'America/Mexico City', value: 'America/Mexico_City' },
  { label: 'America/Sao Paulo', value: 'America/Sao_Paulo' },
  { label: 'America/Buenos Aires', value: 'America/Buenos_Aires' },

  // Europe
  { label: 'Europe/London', value: 'Europe/London' },
  { label: 'Europe/Paris', value: 'Europe/Paris' },
  { label: 'Europe/Berlin', value: 'Europe/Berlin' },
  { label: 'Europe/Madrid', value: 'Europe/Madrid' },
  { label: 'Europe/Rome', value: 'Europe/Rome' },
  { label: 'Europe/Amsterdam', value: 'Europe/Amsterdam' },
  { label: 'Europe/Brussels', value: 'Europe/Brussels' },
  { label: 'Europe/Moscow', value: 'Europe/Moscow' },
  { label: 'Europe/Istanbul', value: 'Europe/Istanbul' },

  // Asia
  { label: 'Asia/Dubai', value: 'Asia/Dubai' },
  // `Asia/Kolkata` is the current name and is not part of the canonical list ICU
  // enumerates (`Asia/Calcutta` is), so it stays pinned to be findable.
  { label: 'Asia/Kolkata', value: 'Asia/Kolkata' },
  { label: 'Asia/Shanghai', value: 'Asia/Shanghai' },
  { label: 'Asia/Hong Kong', value: 'Asia/Hong_Kong' },
  { label: 'Asia/Taipei', value: 'Asia/Taipei' },
  { label: 'Asia/Singapore', value: 'Asia/Singapore' },
  { label: 'Asia/Tokyo', value: 'Asia/Tokyo' },
  { label: 'Asia/Seoul', value: 'Asia/Seoul' },
  { label: 'Asia/Bangkok', value: 'Asia/Bangkok' },
  { label: 'Asia/Jakarta', value: 'Asia/Jakarta' },

  // Oceania
  { label: 'Australia/Sydney', value: 'Australia/Sydney' },
  { label: 'Australia/Melbourne', value: 'Australia/Melbourne' },
  { label: 'Australia/Brisbane', value: 'Australia/Brisbane' },
  { label: 'Australia/Perth', value: 'Australia/Perth' },
  { label: 'Pacific/Auckland', value: 'Pacific/Auckland' },

  // Africa & Middle East
  { label: 'Africa/Cairo', value: 'Africa/Cairo' },
  { label: 'Africa/Johannesburg', value: 'Africa/Johannesburg' },
];

/**
 * Two probe dates, each inside one hemisphere's summer, so a zone with a DST
 * rule reports both of its offsets (`UTC+11/+10`) instead of one that is only
 * right for half of the year.
 */
const OFFSET_PROBES = [Date.UTC(2024, 0, 15), Date.UTC(2024, 6, 15)];

const offsetFormatterCache = new Map<string, Intl.DateTimeFormat>();

const offsetAt = (timeZone: string, timestamp: number): string | null => {
  try {
    let formatter = offsetFormatterCache.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' });
      offsetFormatterCache.set(timeZone, formatter);
    }
    const name = formatter
      .formatToParts(timestamp)
      .find((part) => part.type === 'timeZoneName')?.value;
    if (!name) return null;

    return name.startsWith('GMT') ? `UTC${name.slice(3)}` : name;
  } catch {
    // Not a zone this runtime's ICU knows; the server rejects it as well.
    return null;
  }
};

const describeOffset = (timeZone: string): string | null => {
  const offsets = OFFSET_PROBES.map((timestamp) => offsetAt(timeZone, timestamp));
  if (offsets.some((offset) => offset === null)) return null;

  const [current, ...alternates] = [...new Set(offsets as string[])];
  // `UTC+11/+10`, not `UTC+11/UTC+10`: the prefix is shared, only the sign matters.
  return [current, ...alternates.map((offset) => offset.replace(/^UTC/, ''))].join('/');
};

const supportedTimezones = (): string[] => {
  // Runtimes without zone enumeration (Node < 18, Safari < 15.4) keep the pinned list.
  if (typeof Intl.supportedValuesOf !== 'function') return [];

  return Intl.supportedValuesOf('timeZone');
};

const buildTimezoneOptions = (): TimezoneOption[] => {
  const options: TimezoneOption[] = [];
  const added = new Set<string>();

  const push = (value: string, label: string) => {
    if (added.has(value)) return;
    const offset = describeOffset(value);
    if (!offset) return;

    added.add(value);
    options.push({ label, offset, value });
  };

  for (const pinned of PINNED_TIMEZONES) push(pinned.value, pinned.label);
  // Everything else the server can validate, so no zone needs a code change to
  // become selectable (issue #16158: Australia/Adelaide and friends were missing).
  for (const value of supportedTimezones()) push(value, value.replaceAll('_', ' '));

  return options;
};

let timezoneOptions: TimezoneOption[] | undefined;

/**
 * Zones offered by the scheduler picker: pinned favourites first, then every
 * IANA zone this runtime knows, each listed once.
 */
export const getTimezoneOptions = (): TimezoneOption[] =>
  (timezoneOptions ??= buildTimezoneOptions());

export const WEEKDAYS = [
  { key: 1, label: 'taskSchedule.weekdays.mon' },
  { key: 2, label: 'taskSchedule.weekdays.tue' },
  { key: 3, label: 'taskSchedule.weekdays.wed' },
  { key: 4, label: 'taskSchedule.weekdays.thu' },
  { key: 5, label: 'taskSchedule.weekdays.fri' },
  { key: 6, label: 'taskSchedule.weekdays.sat' },
  { key: 0, label: 'taskSchedule.weekdays.sun' },
] as const;

/** Minutes every plan can pick; any other exact minute is the gated custom time. */
export const STANDARD_MINUTES = [0, 30] as const;

/**
 * The minutes a picker offers. Without custom-time access it stays on the
 * standard ones plus the value already stored, so a schedule set before a
 * downgrade (or by an agent) still reads back as it runs.
 */
export const getMinuteChoices = (canUseCustomMinute: boolean, currentMinute: number): number[] => {
  if (canUseCustomMinute) return Array.from({ length: 60 }, (_, minute) => minute);

  return [...new Set<number>([...STANDARD_MINUTES, currentMinute])].sort((a, b) => a - b);
};

/**
 * Parse cron pattern (minute hour day month weekday) into editable schedule info.
 */
export const parseCronPattern = (
  cronPattern: string,
): {
  hourlyInterval?: number;
  scheduleType: ScheduleType;
  triggerHour: number;
  triggerMinute: number;
  weekdays?: number[];
} => {
  const parts = cronPattern.trim().split(/\s+/);
  if (parts.length !== 5) {
    return { scheduleType: 'daily', triggerHour: 0, triggerMinute: 0 };
  }

  const [minute, hour, , , weekday] = parts;
  const rawMinute = minute === '*' ? 0 : Number.parseInt(minute);
  // Interval minutes such as `*/15` pin no clock minute.
  const triggerMinute = Number.isNaN(rawMinute) ? 0 : rawMinute;

  if (hour.startsWith('*/')) {
    const interval = Number.parseInt(hour.slice(2));
    return { hourlyInterval: interval, scheduleType: 'hourly', triggerHour: 0, triggerMinute };
  }
  if (hour === '*') {
    return { hourlyInterval: 1, scheduleType: 'hourly', triggerHour: 0, triggerMinute };
  }

  const triggerHour = Number.parseInt(hour);

  if (weekday !== '*') {
    return {
      scheduleType: 'weekly',
      triggerHour,
      triggerMinute,
      weekdays: parseCronWeekdays(cronPattern),
    };
  }

  return { scheduleType: 'daily', triggerHour, triggerMinute };
};

/**
 * Replace a single field in a standard 5-field cron expression while preserving
 * all other fields (for example, weekday qualifiers such as `FRI#2` or `5L`).
 * Returns `null` when the pattern is not a 5-field expression.
 */
export const updateCronPatternField = (
  cronPattern: string,
  fieldIndex: 0 | 1 | 2 | 3 | 4,
  value: string,
): string | null => {
  const parts = cronPattern.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  parts[fieldIndex] = value;
  return parts.join(' ');
};

/**
 * Build cron pattern (minute hour day month weekday) from editable schedule info.
 */
export const buildCronPattern = (
  scheduleType: ScheduleType,
  triggerTime: Dayjs,
  hourlyInterval?: number,
  weekdays?: number[],
): string => {
  const minute = triggerTime.minute();
  const hour = triggerTime.hour();

  switch (scheduleType) {
    case 'hourly': {
      const interval = hourlyInterval || 1;
      if (interval === 1) return `${minute} * * * *`;
      return `${minute} */${interval} * * *`;
    }
    case 'daily': {
      return `${minute} ${hour} * * *`;
    }
    case 'weekly': {
      const days =
        weekdays && weekdays.length > 0
          ? [...weekdays].sort((a, b) => a - b).join(',')
          : '0,1,2,3,4,5,6';
      return `${minute} ${hour} * * ${days}`;
    }
  }
};
