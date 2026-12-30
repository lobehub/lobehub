// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useSandboxDriveEntitlement } from './useSandboxDriveEntitlement';

const { entitlement } = vi.hoisted(() => ({
  entitlement: {
    entitled: true,
    migration: { drives: ['personal'], readOnly: false, readOnlyAt: '2026-10-31T00:00:00Z' },
  },
}));
vi.mock('@/store/sandbox', () => ({
  sandboxActions: { useFetchEntitlement: () => ({ isHydrated: true }) },
  sandboxSelectors: { entitlement: () => entitlement },
  useSandboxStore: (selector: () => unknown) => selector(),
}));

afterEach(() => vi.useRealTimers());

it('makes an open drive read-only at the end of a 30-day grace period without a reload', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-01T00:00:00Z'));
  const { result } = renderHook(() => useSandboxDriveEntitlement());
  expect(result.current.migration?.readOnly).toBe(false);
  act(() => vi.advanceTimersByTime(2_147_483_647));
  expect(result.current.migration?.readOnly).toBe(false);
  act(() => vi.advanceTimersByTime(Date.parse(entitlement.migration.readOnlyAt) - Date.now() - 1));
  expect(result.current.migration?.readOnly).toBe(false);
  act(() => vi.advanceTimersByTime(1));
  expect(result.current.migration?.readOnly).toBe(true);
});
