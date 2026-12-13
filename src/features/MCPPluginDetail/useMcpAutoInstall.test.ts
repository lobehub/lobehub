import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useMcpAutoInstall } from './useMcpAutoInstall';

const setup = (overrides: Partial<Parameters<typeof useMcpAutoInstall>[0]> = {}) => {
  const install = vi.fn();
  const onHandled = vi.fn();
  const startChat = vi.fn();
  const initialProps = {
    allowed: true,
    enabled: true,
    identifier: 'github',
    install,
    installed: false,
    name: 'GitHub',
    onHandled,
    ready: true,
    startChat,
    ...overrides,
  };
  const hook = renderHook(
    (props: Parameters<typeof useMcpAutoInstall>[0]) => useMcpAutoInstall(props),
    { initialProps },
  );
  return { ...hook, initialProps, install, onHandled, startChat };
};

describe('useMcpAutoInstall', () => {
  it('opens the chat for an installed server without installing it again', () => {
    const { install, onHandled, startChat } = setup({ installed: true });

    expect(install).not.toHaveBeenCalled();
    expect(onHandled).toHaveBeenCalledTimes(1);
    expect(startChat).toHaveBeenCalledWith('github', 'GitHub');
  });

  it('installs, then opens the chat once the server is installed', () => {
    const { initialProps, install, rerender, startChat } = setup();

    expect(install).toHaveBeenCalledTimes(1);
    expect(startChat).not.toHaveBeenCalled();

    // Installing (or a config / OAuth step finishing later) flips `installed`.
    rerender({ ...initialProps, installed: true });
    expect(startChat).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('waits for the installed list before deciding', () => {
    const { initialProps, install, onHandled, rerender, startChat } = setup({ ready: false });

    expect(onHandled).not.toHaveBeenCalled();

    // The list loads and shows the server is installed: no reinstall.
    rerender({ ...initialProps, installed: true, ready: true });
    expect(install).not.toHaveBeenCalled();
    expect(startChat).toHaveBeenCalledTimes(1);
  });

  it('waits until the chat can be opened', () => {
    const { initialProps, install, rerender } = setup({ startChat: undefined });

    expect(install).not.toHaveBeenCalled();

    rerender({ ...initialProps, startChat: vi.fn() });
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('runs once per mount, even when the parameter lingers', () => {
    const { initialProps, install, onHandled, rerender } = setup();

    rerender({ ...initialProps });
    rerender({ ...initialProps, install: vi.fn() });

    expect(install).toHaveBeenCalledTimes(1);
    expect(onHandled).toHaveBeenCalledTimes(1);
  });

  it('drops the request for a viewer who may not install', () => {
    const { install, onHandled, startChat } = setup({ allowed: false });

    expect(onHandled).toHaveBeenCalledTimes(1);
    expect(install).not.toHaveBeenCalled();
    expect(startChat).not.toHaveBeenCalled();
  });

  it('does not open the chat when an install happens without the deep link', () => {
    const { initialProps, rerender, startChat } = setup({ enabled: false });

    rerender({ ...initialProps, enabled: false, installed: true });
    expect(startChat).not.toHaveBeenCalled();
  });
});
