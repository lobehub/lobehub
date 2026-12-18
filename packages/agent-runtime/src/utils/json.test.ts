import { describe, expect, it } from 'vitest';

import { safeJsonStringify, toJsonSafe } from './json';

describe('safeJsonStringify', () => {
  it('serializes a shared object in sibling branches twice', () => {
    const shared = { x: 1 };

    expect(safeJsonStringify({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}');
    expect(toJsonSafe({ a: shared, list: [shared, shared] })).toEqual({
      a: { x: 1 },
      list: [{ x: 1 }, { x: 1 }],
    });
  });

  it('still marks a true cycle as circular', () => {
    const value: Record<string, unknown> = { name: 'root' };
    value.self = value;

    expect(safeJsonStringify(value)).toBe('{"name":"root","self":"[Circular]"}');
  });

  it('marks only the cyclic branch when a shared object also cycles', () => {
    const shared: Record<string, unknown> = { x: 1 };
    shared.self = shared;

    expect(safeJsonStringify({ a: shared, b: shared })).toBe(
      '{"a":{"x":1,"self":"[Circular]"},"b":{"x":1,"self":"[Circular]"}}',
    );
  });
});
