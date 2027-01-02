import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import QuantumResistantTag from './QuantumResistantTag';

const service = vi.hoisted(() => ({ getTagStyle: vi.fn(), setTagStyle: vi.fn() }));
vi.mock('@/services/deviceKey', () => ({ deviceKeyService: service }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const option = (style: string) =>
  screen.getByRole('button', { name: `deviceSecurity.quantumResistant.style.${style}` });
const chosen = (style: string) => option(style).getAttribute('aria-pressed') === 'true';

const openChoice = async () => {
  render(
    createElement(
      SWRConfig,
      { value: { provider: () => new Map() } },
      createElement(QuantumResistantTag),
    ),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'deviceSecurity.quantumResistant.title' }),
  );
  await screen.findByText('deviceSecurity.quantumResistant.chooseStyle');
};

describe('QuantumResistantTag', () => {
  beforeEach(() => {
    useUserStore.setState({ user: { id: 'user' } as any });
    service.setTagStyle.mockResolvedValue(undefined);
  });
  afterEach(() => vi.resetAllMocks());

  it.each(['', 'of a newer app'])('should be black and gold when "%s" is stored', async (style) => {
    service.getTagStyle.mockResolvedValue(style);
    await openChoice();
    expect(chosen('black-gold')).toBe(true);
  });

  it('should be black and gold when the choice cannot be read', async () => {
    service.getTagStyle.mockRejectedValue(new Error('unimplemented'));
    await openChoice();
    expect(chosen('black-gold')).toBe(true);
  });

  it('should show the stored style, and store another one', async () => {
    service.getTagStyle.mockResolvedValue('titanium');
    await openChoice();
    expect(chosen('titanium')).toBe(true);

    fireEvent.click(option('aurora'));
    await waitFor(() => expect(chosen('aurora')).toBe(true));
    expect(chosen('titanium')).toBe(false);
    expect(service.setTagStyle).toHaveBeenCalledWith('aurora');
  });

  it('should go back when the choice was not stored', async () => {
    service.getTagStyle.mockResolvedValue('titanium');
    service.setTagStyle.mockRejectedValue(new Error('unavailable'));
    await openChoice();
    fireEvent.click(option('aurora'));
    await waitFor(() => expect(service.setTagStyle).toHaveBeenCalled());
    await waitFor(() => expect(chosen('titanium')).toBe(true));
  });
});
