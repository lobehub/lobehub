import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useRunScript } from './useRunScript';

const { refresh, env, closeTab, createTab, writeInput, toggleTerminalPanel } = vi.hoisted(() => ({
  refresh: vi.fn(),
  closeTab: vi.fn(),
  createTab: vi.fn(),
  env: {
    engine: undefined as 'go-v1' | undefined,
    desktop: false,
    online: true,
    cwd: undefined as string | undefined,
    bound: undefined as string | undefined,
  },
  toggleTerminalPanel: vi.fn(),
  writeInput: vi.fn(),
}));

vi.mock('@lobechat/const', () => ({
  get isDesktop() {
    return env.desktop;
  },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/chat', () => ({
  useChatStore: Object.assign(() => 'agent', { getState: () => ({ activeTopicId: 'topic' }) }),
}));
vi.mock('@/store/electron', () => ({
  useElectronStore: () => (env.desktop ? 'local' : undefined),
}));
vi.mock('@/hooks/useEffectiveAgencyConfig', () => ({
  useEffectiveAgencyConfig: () => ({
    deviceEngine: env.engine,
    agencyConfig: env.bound ? { executionTarget: 'device', boundDeviceId: env.bound } : undefined,
  }),
}));
vi.mock('@/hooks/useEffectiveWorkingDirectory', () => ({
  useEffectiveWorkingDirectory: () => env.cwd,
}));
vi.mock('@/store/global', () => ({
  useGlobalStore: { getState: () => ({ toggleTerminalPanel }) },
}));
vi.mock('./store', () => ({
  useChatTerminalStore: { getState: () => ({ closeTab, createTab, setTerminalDevice: vi.fn() }) },
}));
vi.mock('@/store/device', () => ({
  canHostTerminal: () => env.online,
  useDeviceList: () => ({
    mutate: refresh,
    data: [
      { deviceId: 'other', ownedByCaller: true, defaultCwd: '/different' },
      { deviceId: 'shared', ownedByCaller: false },
      { deviceId: 'mine', ownedByCaller: true, defaultCwd: '/work', scope: 'personal' },
    ],
  }),
}));
afterEach(() => {
  env.engine = undefined;
  env.cwd = undefined;
  env.bound = undefined;
  env.desktop = false;
  env.online = true;
  vi.resetAllMocks();
});

const setup = () =>
  renderHook(() => useRunScript({ language: 'shell', script: 'hostname', onClose: vi.fn() }));
const mine = { deviceId: 'mine', ownedByCaller: true, defaultCwd: '/work' };
describe('confirm a shell script', () => {
  it('retains the gateway when opening a shell for a confirmed script', async () => {
    env.engine = 'go-v1';
    refresh.mockResolvedValue([{ ...mine, scope: 'personal' }]);
    createTab.mockResolvedValue({ shell: '/bin/bash', cwd: '/work', writeInput });
    const { result } = setup();
    act(() => result.current.selectDevice('mine'));
    await act(() => result.current.run());
    expect(createTab).toHaveBeenCalledWith('topic', '/work', 'mine', {
      engine: 'go-v1',
      scope: 'personal',
    });
    expect(writeInput).toHaveBeenCalledOnce();
  });
  it('previews the topic directory before selection and submits only the chosen path', async () => {
    env.cwd = '/topic';
    env.bound = 'mine';
    refresh.mockResolvedValue([mine]);
    createTab.mockResolvedValue({ shell: '/bin/bash', cwd: '/picked', writeInput });
    const { result } = setup();
    expect(result.current.cwd).toBe('/topic');
    expect(result.current.disabled).toBe(true);
    expect(result.current.targets.some((d) => d.deviceId === 'shared')).toBe(false);
    act(() => result.current.selectDevice('mine'));
    expect(result.current.cwd).toBe('/topic');
    act(() => result.current.changeDirectory('/picked'));
    await act(() => result.current.run());
    expect(createTab).toHaveBeenCalledWith('topic', '/picked', 'mine');
    expect(writeInput).toHaveBeenCalledTimes(1);
  });
  it('drops the topic and temporary paths when switching machines', () => {
    env.cwd = '/topic';
    env.bound = 'another';
    const { result } = setup();
    act(() => result.current.selectDevice('mine'));
    expect(result.current.cwd).toBe('/work');
    act(() => result.current.changeDirectory('/private'));
    act(() => result.current.selectDevice('other'));
    expect(result.current.cwd).toBe('/different');
  });
  it('uses a local terminal and allows clearing the topic directory for one run', async () => {
    env.desktop = true;
    env.cwd = '/topic';
    createTab.mockResolvedValue({ shell: '/bin/bash', cwd: '/home', writeInput });
    const { result } = setup();
    expect(result.current.cwd).toBe('/topic');
    act(() => result.current.changeDirectory(null));
    expect(result.current.cwd).toBeUndefined();
    expect(createTab).not.toHaveBeenCalled();
    await act(() => result.current.run());
    expect(createTab).toHaveBeenCalledWith('topic', undefined, undefined);
    expect(writeInput).toHaveBeenCalledTimes(1);
    expect(toggleTerminalPanel).toHaveBeenCalledWith(true);
  });
  it('does not reuse a remote directory for the local desktop', () => {
    env.desktop = true;
    env.bound = 'other';
    env.cwd = '/remote';
    expect(setup().result.current.cwd).toBeUndefined();
  });
  it('blocks a disconnected selection', async () => {
    const { result, rerender } = setup();
    act(() => result.current.selectDevice('mine'));
    expect(result.current.disabled).toBe(false);
    env.online = false;
    rerender();
    expect(result.current.disabled).toBe(true);
    await act(() => result.current.run());
    expect(createTab).not.toHaveBeenCalled();
  });
  it.each([[], [{ ...mine, ownedByCaller: false }], [{ ...mine, defaultCwd: '/changed' }]])(
    'revalidates the target before launch (%#)',
    async (...devices) => {
      refresh.mockResolvedValue(devices);
      const { result } = setup();
      act(() => result.current.selectDevice('mine'));
      await act(() => result.current.run());
      expect(result.current.error).toBeTruthy();
      expect(result.current.disabled).toBe(true);
      expect(createTab).not.toHaveBeenCalled();
    },
  );
  it('closes a terminal that silently fell back to home without sending the script', async () => {
    refresh.mockResolvedValue([mine]);
    createTab.mockResolvedValue({ shell: '/bin/bash', id: 'bad-tab', cwd: '/home', writeInput });
    const { result } = setup();
    act(() => result.current.selectDevice('mine'));
    await act(() => result.current.run());
    expect(result.current.error).toBe('terminalPanel.script.unsupported');
    expect(closeTab).toHaveBeenCalledWith('topic', 'bad-tab');
    expect(toggleTerminalPanel).not.toHaveBeenCalled();
    expect(writeInput).not.toHaveBeenCalled();
  });
});
