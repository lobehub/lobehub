/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import MemorySetting from './Memory';

const setSettingsMock = vi.hoisted(() => vi.fn());
const updateLabMock = vi.hoisted(() => vi.fn());
const business = vi.hoisted(() => ({ enabled: false }));
const labMock = vi.hoisted(() => ({ value: {} as { enableNightlyReview?: boolean } }));
const memorySettingsMock = vi.hoisted(() => ({ value: {} as { enabled?: boolean } }));

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get ENABLE_BUSINESS_FEATURES() {
    return business.enabled;
  },
}));

vi.mock('@/hooks/useSaveState', () => ({
  useSaveState: () => ({
    lastSavedAt: undefined,
    retry: vi.fn(),
    save: (callback: () => void) => callback(),
    status: 'idle',
  }),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      defaultSettings: {},
      isUserStateInit: true,
      preference: { lab: labMock.value },
      setSettings: setSettingsMock,
      settings: { memory: memorySettingsMock.value },
      updateLab: updateLabMock,
    }),
}));

vi.mock('@/components/Editor/AutoSaveHint', () => ({ default: () => null }));
vi.mock('@/const/layoutTokens', () => ({ FORM_STYLE: {} }));
vi.mock('@/features/ModelSwitchPanel/components/ControlsForm/LevelSlider', () => ({
  default: () => null,
}));

describe('MemorySetting', () => {
  afterEach(cleanup);

  beforeEach(() => {
    vi.clearAllMocks();
    memorySettingsMock.value = {};
    labMock.value = {};
    business.enabled = false;
  });

  it('shows memory as enabled when the setting has not been persisted', () => {
    render(<MemorySetting />);

    const toggle = screen.getByRole('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('persists toggle changes', () => {
    memorySettingsMock.value = { enabled: false };
    render(<MemorySetting />);

    const toggle = screen.getByRole('switch');
    fireEvent.click(toggle);

    expect(setSettingsMock).toHaveBeenCalledWith({ memory: { enabled: true } });
  });

  it('leaves nightly review out where no nightly job runs', () => {
    render(<MemorySetting />);

    expect(screen.queryByText('memory.nightlyReview.title')).toBeNull();
  });

  it('shows nightly review as on by default and turns it off', () => {
    business.enabled = true;
    render(<MemorySetting />);

    const toggle = screen.getAllByRole('switch')[1];
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);

    expect(updateLabMock).toHaveBeenCalledWith({ enableNightlyReview: false });
    expect(setSettingsMock).not.toHaveBeenCalled();
  });

  it('keeps nightly review off for a user who had turned it off in Labs', () => {
    business.enabled = true;
    labMock.value = { enableNightlyReview: false };
    render(<MemorySetting />);

    expect(screen.getAllByRole('switch')[1].getAttribute('aria-checked')).toBe('false');
  });
});
