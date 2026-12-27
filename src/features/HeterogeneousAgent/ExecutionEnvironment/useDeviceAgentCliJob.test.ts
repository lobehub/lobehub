import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode, useEffect } from 'react';
import { SWRConfig, useSWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setScopedMutate } from '@/libs/swr/mutate';
import { deviceService } from '@/services/device';
import { useAgentCliStore } from '@/store/device';
import { initialAgentCliState } from '@/store/device/agentCli/store';

import { useDeviceAgentCliJob } from './useDeviceAgentCliJob';

const running = {
  action: 'update' as const,
  agentType: 'claude-code',
  startedAt: 1,
  status: 'running' as const,
};
const succeeded = {
  ...running,
  finishedAt: 2,
  fromVersion: '2.1.301',
  status: 'succeeded' as const,
  version: '2.1.316',
};

/** The replica driver writes to the cache through the app's `mutate`, as the root provider wires it. */
const MutateBridge = () => {
  const { mutate } = useSWRConfig();
  useEffect(() => setScopedMutate(mutate), [mutate]);
  return null;
};

// A fresh SWR cache and store per test, so one test's job never answers another's.
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    SWRConfig,
    { value: { dedupingInterval: 0, provider: () => new Map() } },
    createElement(MutateBridge),
    children,
  );

const renderUpdate = (enabled = true, action: 'install' | 'update' = 'update') => {
  const onFinish = vi.fn();
  const view = renderHook(
    () =>
      useDeviceAgentCliJob({
        action,
        agentType: 'claude-code',
        deviceId: 'device-1',
        enabled,
        onFinish,
      }),
    { wrapper },
  );
  return { ...view, onFinish };
};

describe('useDeviceAgentCliJob', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    useAgentCliStore.setState(initialAgentCliState);
  });

  it('never asks a device that cannot update the CLI', () => {
    const getAgentCliJob = vi.spyOn(deviceService, 'getAgentCliJob');

    renderUpdate(false);

    expect(getAgentCliJob).not.toHaveBeenCalled();
  });

  it('shows an update already running on the device', async () => {
    vi.spyOn(deviceService, 'getAgentCliJob').mockResolvedValue({
      job: running,
      canInstall: true,
      status: 'ok',
    });

    const { result } = renderUpdate();

    await waitFor(() => expect(result.current.job).toEqual(running));
    expect(deviceService.getAgentCliJob).toHaveBeenCalledWith({
      agentType: 'claude-code',
      deviceId: 'device-1',
    });
  });

  it('polls a started update until it ends, then re-scans once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const getAgentCliJob = vi
      .spyOn(deviceService, 'getAgentCliJob')
      .mockResolvedValueOnce({ job: null, canInstall: true, status: 'ok' })
      .mockResolvedValueOnce({ job: running, canInstall: true, status: 'ok' })
      .mockResolvedValue({ job: succeeded, canInstall: true, status: 'ok' });
    vi.spyOn(deviceService, 'startAgentCliUpdate').mockResolvedValue({
      job: running,
      status: 'ok',
    });

    const { onFinish, result } = renderUpdate();
    await waitFor(() => expect(getAgentCliJob).toHaveBeenCalledTimes(1));

    await act(() => result.current.start());
    expect(result.current.job).toEqual(running);
    expect(onFinish).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(2000));

    await waitFor(() => expect(result.current.job).toEqual(succeeded));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(result.current.failed).toBe(false);
  });

  it('reports a device that refused the update', async () => {
    vi.spyOn(deviceService, 'getAgentCliJob').mockResolvedValue({
      job: null,
      canInstall: true,
      status: 'ok',
    });
    vi.spyOn(deviceService, 'startAgentCliUpdate').mockResolvedValue({
      message: 'device offline',
      status: 'unavailable',
    });

    const { result } = renderUpdate();
    await act(() => result.current.start());

    expect(result.current.failed).toBe(true);
    expect(result.current.error).toBe('device offline');
  });

  it('reports the output of an update that failed on the device', async () => {
    vi.spyOn(deviceService, 'getAgentCliJob').mockResolvedValue({
      job: { ...running, error: 'EACCES: denied', status: 'failed' },
      canInstall: true,
      status: 'ok',
    });

    const { result } = renderUpdate();

    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.error).toBe('EACCES: denied');
  });

  it('starts an install and says who may', async () => {
    const install = { ...running, action: 'install' as const };
    vi.spyOn(deviceService, 'getAgentCliJob')
      .mockResolvedValueOnce({ canInstall: true, job: null, status: 'ok' })
      .mockResolvedValue({ canInstall: true, job: install, status: 'ok' });
    const startInstall = vi
      .spyOn(deviceService, 'startAgentCliInstall')
      .mockResolvedValue({ job: install, status: 'ok' });

    const { result } = renderUpdate(true, 'install');
    await waitFor(() => expect(result.current.canInstall).toBe(true));
    await act(() => result.current.start());

    expect(startInstall).toHaveBeenCalledWith({ agentType: 'claude-code', deviceId: 'device-1' });
    expect(result.current.job).toEqual(install);
  });

  it('keeps following a running job through a poll that fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(deviceService, 'getAgentCliJob')
      .mockResolvedValueOnce({ canInstall: true, job: running, status: 'ok' })
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({ canInstall: true, message: 'timeout', status: 'unavailable' })
      .mockResolvedValue({ canInstall: true, job: succeeded, status: 'ok' });

    const { onFinish, result } = renderUpdate();
    await waitFor(() => expect(result.current.job).toEqual(running));
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(result.current.job).toEqual(running);
    expect(onFinish).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(2000));
    await waitFor(() => expect(result.current.job).toEqual(succeeded));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith(succeeded);
  });

  it('keeps a started job over an older answer that arrives after it', async () => {
    let answerFirst!: (value: { canInstall: boolean; job: null; status: 'ok' }) => void;
    vi.spyOn(deviceService, 'getAgentCliJob')
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)) as never)
      .mockResolvedValue({ canInstall: true, job: running, status: 'ok' });
    vi.spyOn(deviceService, 'startAgentCliUpdate').mockResolvedValue({
      job: running,
      status: 'ok',
    });

    const { onFinish, result } = renderUpdate();
    await act(() => result.current.start());
    expect(result.current.job).toEqual(running);

    await act(async () => answerFirst({ canInstall: true, job: null, status: 'ok' }));
    expect(result.current.job).toEqual(running);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it('follows a job started after the first read failed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(deviceService, 'getAgentCliJob')
      .mockRejectedValueOnce(new Error('gateway timeout'))
      .mockResolvedValueOnce({ canInstall: true, job: running, status: 'ok' })
      .mockResolvedValue({ canInstall: true, job: succeeded, status: 'ok' });
    vi.spyOn(deviceService, 'startAgentCliUpdate').mockResolvedValue({
      job: running,
      status: 'ok',
    });

    const { onFinish, result } = renderUpdate();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(() => result.current.start());
    await act(() => vi.advanceTimersByTimeAsync(2000));

    await waitFor(() => expect(result.current.job).toEqual(succeeded));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith(succeeded);
    expect(result.current.endedHere).toBe(true);
  });

  it('tells a job that ended before from one it followed', async () => {
    vi.spyOn(deviceService, 'getAgentCliJob').mockResolvedValue({
      canInstall: true,
      job: succeeded,
      status: 'ok',
    });

    const { result } = renderUpdate();

    await waitFor(() => expect(result.current.job).toEqual(succeeded));
    expect(result.current.endedHere).toBe(false);
  });

  it('does not report the failure of another kind of job', async () => {
    const failed = {
      ...running,
      action: 'install' as const,
      error: 'x',
      status: 'failed' as const,
    };
    vi.spyOn(deviceService, 'getAgentCliJob').mockResolvedValue({
      canInstall: true,
      job: failed,
      status: 'ok',
    });

    const { result } = renderUpdate();

    await waitFor(() => expect(result.current.job).toEqual(failed));
    expect(result.current.failed).toBe(false);
  });
});
