const parse = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

export const chipValues = (value: unknown): string[] => {
  const list = typeof value === 'string' ? parse(value) : value;
  return Array.isArray(list) ? list.map(String) : [];
};

const pad = (value: number) => String(value).padStart(2, '0');

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

export const isoDate = (date: Date | string | null | undefined): string => {
  if (typeof date === 'string') return ISO_DAY.exec(date)?.[0] ?? '';
  return date && !Number.isNaN(date.getTime())
    ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    : '';
};
