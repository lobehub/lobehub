import type { SentAtMetadata } from '@lobechat/types';

import { escapeXmlAttr } from '../search/xmlEscape';

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const isValidTimezone = (timezone: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
};

/** `GMT+8`, `GMT-03:30`, `GMT` → `+08:00`, `-03:30`, `+00:00`. */
const toUtcOffset = (gmtOffset: string | undefined) => {
  const match = gmtOffset?.match(/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) return '+00:00';
  const [, sign, hours, minutes = '00'] = match;
  return `${sign}${hours.padStart(2, '0')}:${minutes}`;
};

/**
 * The moment a user message was sent, as the wall-clock time of the user's
 * timezone. Stamped once when the message is created; an unknown or missing
 * timezone falls back to UTC.
 */
export const buildSentAt = (now: Date, timezone?: string | null): SentAtMetadata => {
  const tz = timezone && isValidTimezone(timezone) ? timezone : 'UTC';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
      minute: '2-digit',
      month: '2-digit',
      second: '2-digit',
      timeZone: tz,
      timeZoneName: 'longOffset',
      year: 'numeric',
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );

  return {
    time: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${toUtcOffset(parts.timeZoneName)}`,
    timezone: tz,
  };
};

/** The weekday of the persisted local date, independent of the server's clock and timezone. */
const weekdayOf = (time: string) => {
  const match = time.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return undefined;
  const [, year, month, day] = match;
  const weekday = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay();
  return Number.isNaN(weekday) ? undefined : WEEKDAYS[weekday];
};

/**
 * Renders a persisted `sentAt` as the `<sent_at>` tag the model reads. It only
 * reads the stored fields, so a message replayed from history renders the same
 * text every time and keeps the prompt-cache prefix intact.
 */
export const formatSentAtTag = (sentAt: SentAtMetadata | undefined): string | undefined => {
  if (!sentAt?.time) return undefined;

  const attrs = [`time="${escapeXmlAttr(sentAt.time)}"`];
  const weekday = weekdayOf(sentAt.time);
  if (weekday) attrs.push(`weekday="${weekday}"`);
  if (sentAt.timezone) attrs.push(`timezone="${escapeXmlAttr(sentAt.timezone)}"`);

  return `<sent_at ${attrs.join(' ')} />`;
};
