import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DeviceField from './DeviceField';

const mocks = vi.hoisted(() => ({ isDesktop: false }));

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  get isDesktop() {
    return mocks.isDesktop;
  },
}));

vi.mock('@/features/ExecutionTargetPicker', () => ({
  ExecutionTargetIcon: () => null,
}));

beforeEach(() => {
  mocks.isDesktop = false;
});

afterEach(() => {
  cleanup();
});

describe('DeviceField', () => {
  it('lists chat-only first and the cloud host last as coming soon, not choosable, on the web', () => {
    render(<DeviceField value={'none'} onChange={vi.fn()} />);

    const radios = screen.getAllByRole('radio');
    expect(radios.map((radio) => radio.dataset.device)).toEqual(['none', 'sandbox', 'cloudHost']);
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    expect(radios[1]).toHaveTextContent('settingAgent.device.sandbox.free');
    expect(radios[2]).toBeDisabled();
    expect(radios[2]).toHaveTextContent('settingAgent.device.cloudHost.soon');
  });

  it('offers this computer on the desktop app', () => {
    mocks.isDesktop = true;
    render(<DeviceField value={'none'} onChange={vi.fn()} />);

    expect(screen.getAllByRole('radio').map((radio) => radio.dataset.device)).toEqual([
      'none',
      'local',
      'sandbox',
      'cloudHost',
    ]);
  });

  it('reports a chosen row and ignores the cloud host', () => {
    const onChange = vi.fn();
    render(<DeviceField value={'none'} onChange={onChange} />);

    fireEvent.click(screen.getByText('settingAgent.device.sandbox.title'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('sandbox');

    fireEvent.click(screen.getByText('settingAgent.device.cloudHost.title'));
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('moves with the arrow keys among the rows that can be chosen', () => {
    const onChange = vi.fn();
    render(<DeviceField value={'sandbox'} onChange={onChange} />);

    fireEvent.keyDown(screen.getAllByRole('radio')[1], { key: 'ArrowDown' });
    // Skips the disabled cloud host and wraps to the first choosable row.
    expect(onChange).toHaveBeenCalledExactlyOnceWith('none');
  });
});
