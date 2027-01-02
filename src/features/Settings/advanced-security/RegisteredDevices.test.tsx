import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import RegisteredDevices from './RegisteredDevices';

const list = vi.hoisted(() => vi.fn());
vi.mock('@/services/deviceKey', () => ({
  deviceKeyService: { getTagStyle: async () => '', list },
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const device = (name: string, level: string, quantumResistant = false) => ({
  level,
  name,
  platform: 'darwin',
  publicKey: `key of ${name}`,
  quantumResistant,
  registeredAt: 0,
  securityCode: `code of ${name}`,
});
const show = (props: { except?: string; others?: boolean }) =>
  render(
    createElement(
      SWRConfig,
      { value: { provider: () => new Map() } },
      createElement(RegisteredDevices, props),
    ),
  );

describe('RegisteredDevices', () => {
  beforeEach(() => {
    useUserStore.setState({ user: { id: 'user' } as any });
  });
  afterEach(() => vi.clearAllMocks());

  it('should show the other devices with their code and level, without this computer', async () => {
    list.mockResolvedValue([device('this', 'system'), device('laptop', 'hardware')]);
    show({ except: 'key of this', others: true });

    expect(await screen.findByText('laptop')).toBeTruthy();
    expect(screen.getByText('code of laptop')).toBeTruthy();
    expect(screen.getByText('deviceSecurity.level.hardware')).toBeTruthy();
    expect(screen.queryByText('this')).toBeNull();
  });

  it('should mark only the devices whose key is quantum-resistant', async () => {
    list.mockResolvedValue([device('old', 'hardware'), device('new', 'hardware', true)]);
    show({ others: true });

    expect(await screen.findByText('new')).toBeTruthy();
    expect(screen.getAllByText('deviceSecurity.quantumResistant.title')).toHaveLength(1);
  });

  it('should say so when there is no other device', async () => {
    list.mockResolvedValue([device('this', 'system')]);
    show({ except: 'key of this', others: true });
    expect(await screen.findByText('deviceSecurity.devices.emptyOthers')).toBeTruthy();
  });

  it('should not pass a failed request off as an empty list', async () => {
    list.mockRejectedValue(new Error('unavailable'));
    show({ others: true });
    expect(await screen.findByText('deviceSecurity.devices.loadFailed')).toBeTruthy();
    expect(screen.queryByText('deviceSecurity.devices.emptyOthers')).toBeNull();
  });
});
