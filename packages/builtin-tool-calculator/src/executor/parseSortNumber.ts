/**
 * Parse a number accepted by the calculator `sort` tool.
 *
 * A string must be a complete numeric literal; parseFloat silently stops at
 * the first non-numeric character and turned `"1,234.50"` into `1`, `"12abc"`
 * into `12`, and `"3.14 USD"` into `3.14` while still reporting success.
 * Common grouping separators are normalized before parsing.
 */
export function parseSortNumber(num: number | string): number {
  if (typeof num === 'number') {
    if (Number.isNaN(num)) throw new Error(`Invalid number: ${num}`);
    return num;
  }

  const text = num.trim();
  let normalized = text;

  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) {
    normalized = text.replace(/,/g, '');
  } else if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(text)) {
    normalized = text.replace(/\./g, '').replace(',', '.');
  } else if (/^[+-]?\d{1,3}(?:[ _]\d{3})+(?:\.\d+)?$/.test(text)) {
    normalized = text.replace(/[ _]/g, '');
  }

  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) {
    throw new Error(`Invalid number: ${num}`);
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid number: ${num}`);
  return parsed;
}
