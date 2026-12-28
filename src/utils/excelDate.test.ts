import { Workbook } from 'exceljs';
import { describe, expect, it } from 'vitest';

import { excelDateToText } from './excelDate';

const HOUR = 1 / 24;

/** Stores `serial` (Excel's count of days) in a file and formats the cell that exceljs reads back. */
const format = async (serial: number, numFmt: string, date1904 = false) => {
  const workbook = new Workbook();
  workbook.properties.date1904 = date1904;
  const cell = workbook.addWorksheet('Sheet').getCell('A1');
  cell.value = serial;
  cell.numFmt = numFmt;

  const loaded = new Workbook();
  await loaded.xlsx.load(await workbook.xlsx.writeBuffer());
  const loadedCell = loaded.worksheets[0].getCell('A1');

  return excelDateToText(loadedCell.value as Date, loadedCell);
};

describe('excelDateToText', () => {
  it.each([
    ['mm-dd-yy', 46_384, '2026-12-28'],
    // The format hides the time, or there is none to show.
    ['yyyy-mm-dd', 46_384 + 17.75 * HOUR, '2026-12-28'],
    ['yyyy-mm-dd hh:mm:ss', 46_384, '2026-12-28'],
    ['mm-dd-yy', 0, '1899-12-30'],
    // A literal is not an hour.
    ['d" th "mmmm yyyy', 46_384 + 17.75 * HOUR, '2026-12-28'],
  ])('keeps the date of a date cell: %s', async (numFmt, serial, expected) => {
    expect(await format(serial, numFmt)).toBe(expected);
  });

  it.each([
    ['h:mm', 9 * HOUR, '09:00'],
    ['h:mm', 0, '00:00'],
    ['[$-409]h:mm AM/PM;@', 17.5 * HOUR, '17:30'],
    ['h:mm:ss', 17.5 * HOUR + 35 / 86_400, '17:30:35'],
    ['h"h"mm', 17.5 * HOUR, '17:30'],
    ['mmss.0', 83.4 / 86_400, '00:01:23.4'],
    // Rounded to the second, as 17:45 is not exact in days.
    ['h:mm', 0.739_583_3, '17:45'],
    // Time formats show the time of day only.
    ['h:mm', 46_384 + 17.75 * HOUR, '17:45'],
  ])('shows the time of a time cell: %s', async (numFmt, serial, expected) => {
    expect(await format(serial, numFmt)).toBe(expected);
  });

  it.each([
    // Built-in format 22, `m/d/yy h:mm`, as exceljs spells it.
    ['m/d/yy "h":mm', 46_384 + 17.75 * HOUR, '2026-12-28 17:45'],
    ['yyyy-mm-dd hh:mm:ss', 46_384 + 17.75 * HOUR, '2026-12-28 17:45:00'],
    ['dd/mm hh:mm', 46_384 + 17.75 * HOUR, '2026-12-28 17:45'],
    ['yyyy-mm-dd hh:mm', 9 * HOUR, '09:00'],
  ])('shows both for a date with a time: %s', async (numFmt, serial, expected) => {
    expect(await format(serial, numFmt)).toBe(expected);
  });

  it.each([
    ['[h]:mm', 8.5 * HOUR, '8:30'],
    ['[h]:mm', 26.5 * HOUR, '26:30'],
    ['[h]:mm:ss', 1000 * HOUR + 15 / 86_400, '1000:00:15'],
    ['[mm]:ss', 90 / 1440, '1:30:00'],
    ['[h]:mm', -1.5 * HOUR, '-1:30'],
    ['d" d "h" h"', 26.5 * HOUR, '26:30'],
  ])('counts the hours of a duration: %s', async (numFmt, serial, expected) => {
    expect(await format(serial, numFmt)).toBe(expected);
    expect(await format(serial, numFmt, true)).toBe(expected);
  });

  it.each([
    ['yyyy-mm-dd;[Red]-[h]:mm', 46_384 + 17.75 * HOUR, '2026-12-28'],
    ['yyyy-mm-dd;[Red]-[h]:mm', -1.5 * HOUR, '-1:30'],
    ['[h]:mm;-[h]:mm;"-"', 26.5 * HOUR, '26:30'],
    ['[h]:mm;-[h]:mm;"-"', 0, '0:00'],
    ['yyyy-mm-dd;@', 46_384 + 17.75 * HOUR, '2026-12-28'],
    ['[<1]h:mm;[h]:mm', 26.5 * HOUR, '26:30'],
  ])('uses the section of the format for the value: %s', async (numFmt, serial, expected) => {
    expect(await format(serial, numFmt)).toBe(expected);
  });

  it('reads dates and times of the 1904 date system', async () => {
    expect(await format(9 * HOUR, 'h:mm', true)).toBe('09:00');
    expect(await format(44_922 + 17.75 * HOUR, 'yyyy-mm-dd hh:mm', true)).toBe('2026-12-28 17:45');
  });

  it('uses the format of the first cell for a merged range', () => {
    const sheet = new Workbook().addWorksheet('Sheet');
    sheet.getCell('A1').value = new Date('1899-12-30T09:00:00Z');
    sheet.mergeCells('A1:B1');
    sheet.getCell('A1').numFmt = 'h:mm';
    const merged = sheet.getCell('B1');
    merged.style = {};

    expect(excelDateToText(merged.value as Date, merged)).toBe('09:00');
  });
});
