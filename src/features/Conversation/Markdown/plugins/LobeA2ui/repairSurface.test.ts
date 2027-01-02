import { describe, expect, it } from 'vitest';

import { parseInlineSurface } from './inlineSurface';
import { dropRepeatedChildren } from './repairSurface';

const childrenById = (components: object[]) => {
  const repaired: any[] | undefined = dropRepeatedChildren(
    parseInlineSurface(JSON.stringify(components))!,
  );
  const drawn = repaired?.find((operation) => operation.updateComponents);
  return (
    drawn &&
    Object.fromEntries(
      drawn.updateComponents.components.map((component: any) => [component.id, component.children]),
    )
  );
};
const box = (id: string, ...children: string[]) => ({ children, component: 'Column', id });

describe('dropRepeatedChildren', () => {
  it('keeps a part in its most deeply nested place', () => {
    expect(
      childrenById([box('root', 'a', 'b', 'c'), box('a', 'b'), box('b', 'c'), box('c')]),
    ).toEqual({ a: ['b'], b: ['c'], c: [], root: ['a'] });
  });

  it('keeps the first of two equally deep places', () => {
    expect(childrenById([box('root', 'a', 'b'), box('a', 'c'), box('b', 'c'), box('c')])).toEqual({
      a: ['c'],
      b: [],
      c: [],
      root: ['a', 'b'],
    });
  });

  it('keeps the place the root reaches over one it does not', () => {
    expect(childrenById([box('root', 'a'), box('stray', 'a'), box('a')])).toEqual({
      a: [],
      root: ['a'],
      stray: [],
    });
  });

  it('leaves alone a card with nothing repeated', () => {
    expect(childrenById([box('root', 'a'), box('a')])).toBeUndefined();
  });

  it('gives up when parts contain each other, rather than lose them', () => {
    expect(childrenById([box('root', 'a'), box('a', 'b'), box('b', 'a')])).toBeUndefined();
  });
});
