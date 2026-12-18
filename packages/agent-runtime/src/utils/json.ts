export type JsonSafeValue =
  boolean | null | number | string | readonly JsonSafeValue[] | JsonSafeObject;

export interface JsonSafeObject {
  readonly [key: string]: JsonSafeValue;
}

export const safeJsonStringify = (value: unknown): string => {
  // Only ancestors of the current value form a cycle. The same object used
  // in two sibling branches is shared, not circular, and must serialize twice.
  const ancestors: object[] = [];

  try {
    return (
      JSON.stringify(value, function (_key, item) {
        if (typeof item === 'bigint') return item.toString();
        if (typeof item === 'object' && item !== null) {
          while (ancestors.length > 0 && ancestors.at(-1) !== this) ancestors.pop();
          if (ancestors.includes(item as object)) return '[Circular]';
          ancestors.push(item as object);
        }
        return item;
      }) ?? 'null'
    );
  } catch {
    return JSON.stringify({
      message: 'Failed to serialize JSON value',
      name: 'JsonSerializationFailure',
    });
  }
};

export const toJsonSafe = (value: unknown): JsonSafeValue => {
  try {
    return JSON.parse(safeJsonStringify(value)) as JsonSafeValue;
  } catch {
    return String(value);
  }
};
