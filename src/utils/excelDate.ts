import type { Cell } from 'exceljs';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Text for a cell that exceljs reads as a `Date`: `2026-12-28`, `17:45`, `2026-12-28 17:45` or, for
 * a duration, `26:30`.
 *
 * Excel stores dates, times and durations alike, as a number of days since the end of 1899, so
 * 09:00 arrives as `1899-12-30T09:00Z`. Only the number format says which of them a cell shows.
 * Excel times have no time zone and exceljs puts them in UTC, so they are read in UTC as well.
 */
export const excelDateToText = (value: Date, cell: Cell): string => {
  // In a merged range only the first cell is sure to carry the format.
  const { numFmt = '', workbook } = cell.master;
  const epoch = workbook.properties.date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const serial = value.getTime() - epoch;

  const format = numFmt
    // exceljs has a quoted h in built-in format 22, `m/d/yy h:mm`. Other quoted text is literal.
    .replace('"h":mm', 'h:mm')
    // Drop literals, colors and locales, keep the elapsed-time tokens [h], [m] and [s].
    // An escaped `\h` can't be recognized: exceljs has already removed the backslash.
    .replaceAll(/"[^"]*"|\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, '');
  // `positive;negative;zero`, unless there are conditions: `[<1]h:mm;[h]:mm` is read as a whole.
  const sections = /\[[<=>]/.test(numFmt) ? [format] : format.split(';');
  // A section without date parts, like `@` or `"-"`, says nothing about the value.
  const section = sections[serial < 0 ? 1 : serial === 0 ? 2 : 0] ?? '';
  const tokens = /[dhmsy]/i.test(section) ? section : sections[0];
  if (!/[hs]/i.test(tokens)) return value.toISOString().slice(0, 10);

  const fraction = /s\]?\.(0{1,3})/i.exec(tokens)?.[1].length ?? 0;
  // Round to what the format can show: 17:45 in days is not exact and may read 17:44:59.997.
  const unit = 1000 / 10 ** fraction;
  const time = Math.round(serial / unit) * unit;
  const day = Math.floor(time / DAY_MS);

  const clockEnd = !/s/i.test(tokens) ? 5 : fraction ? 9 + fraction : 8;
  const clock = (ms: number) => new Date(ms).toISOString().split('T')[1].slice(0, clockEnd);

  if (!tokens.includes('[')) {
    const hasDay = /d/i.test(tokens);
    // Day 0 is a time without a date. A day without a month or year is a count: `d "days" h:mm`.
    const isDate = /[bey]|m{3}/i.test(tokens) ? day !== 0 : hasDay && day > 31;

    if (isDate) {
      const date = new Date(epoch + time).toISOString().split('T')[0];
      return time % DAY_MS === 0 ? date : `${date} ${clock(epoch + time)}`;
    }
    if (day === 0 || (day > 0 && !hasDay)) return clock(epoch + time);
  }

  const size = Math.abs(time);
  return `${time < 0 ? '-' : ''}${Math.floor(size / HOUR_MS)}${clock(size).slice(2)}`;
};
