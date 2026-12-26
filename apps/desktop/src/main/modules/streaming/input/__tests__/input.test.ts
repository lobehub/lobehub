import { describe, expect, it } from 'vitest';

import { PointerOrder } from '../pointerOrder';

describe('PointerOrder', () => {
  it('drops a move that arrives after a newer event', () => {
    const order = new PointerOrder();
    expect(order.acceptMove(1)).toBe(true);
    expect(order.acceptMove(3)).toBe(true);
    expect(order.acceptMove(2)).toBe(false);
  });

  it('drops moves older than a reliable down/up already applied', () => {
    const order = new PointerOrder();
    order.applied(5); // the `up` with sequence 5 came over the reliable channel first
    expect(order.acceptMove(4)).toBe(false);
    expect(order.acceptMove(6)).toBe(true);
  });
});
