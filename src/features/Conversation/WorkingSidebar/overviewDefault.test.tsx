import { renderHook } from '@testing-library/react';
import { type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { useGlobalStore } from '@/store/global';

import { useShowWorkingOverview, WorkingOverviewDefaultOpenContext } from './overviewDefault';

const status = useGlobalStore.getState().status;
const setStatus = (patch: Partial<typeof status>) =>
  useGlobalStore.setState({ status: { ...status, ...patch } }, false);

const closedByDefault = ({ children }: { children: ReactNode }) => (
  <WorkingOverviewDefaultOpenContext value={false}>{children}</WorkingOverviewDefaultOpenContext>
);

afterEach(() => {
  useGlobalStore.setState({ status }, false);
});

describe('useShowWorkingOverview', () => {
  it('opens the overview by default in the agent chat', () => {
    setStatus({ showRightPanel: false, showWorkingOverview: undefined });

    expect(renderHook(() => useShowWorkingOverview()).result.current).toBe(true);
  });

  it('keeps it closed by default where the page turns the default off', () => {
    setStatus({ showRightPanel: false, showWorkingOverview: undefined });

    const { result } = renderHook(() => useShowWorkingOverview(), { wrapper: closedByDefault });

    expect(result.current).toBe(false);
  });

  it('follows an explicit toggle on either page', () => {
    setStatus({ showRightPanel: false, showWorkingOverview: true });

    const { result } = renderHook(() => useShowWorkingOverview(), { wrapper: closedByDefault });

    expect(result.current).toBe(true);
  });
});
