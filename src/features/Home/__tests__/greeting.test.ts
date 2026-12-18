import { afterEach, describe, expect, it, vi } from 'vitest';

import { getGreetingKey, subscribeGreetingSnapshot } from '../greeting';

describe('getGreetingKey', () => {
  it.each([
    [0, 'evening'],
    [5, 'evening'],
    [6, 'morning'],
    [11, 'morning'],
    [12, 'afternoon'],
    [17, 'afternoon'],
    [18, 'evening'],
    [23, 'evening'],
  ] as const)('greets local hour %i as %s', (hour, expected) => {
    expect(getGreetingKey(hour)).toBe(expected);
  });
});

describe('subscribeGreetingSnapshot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('notifies when a hidden page becomes visible, and stops after unsubscribe', () => {
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get');
    const onChange = vi.fn();
    const unsubscribe = subscribeGreetingSnapshot(onChange);

    visibilitySpy.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(onChange).not.toHaveBeenCalled();

    visibilitySpy.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(onChange).toHaveBeenCalledTimes(1);

    unsubscribe();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
