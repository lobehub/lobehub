import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ComponentProps, createElement } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import RegisteredDevices from './RegisteredDevices';

const confirm = vi.hoisted(() => vi.fn());
const account = (...keys: string[]) => ({
  masterKeyId: keys.length > 0 ? 'id' : '',
  recoveryMethods: [],
  shares: keys.map((publicKey) => ({ publicKey })),
});
const getMasterKey = vi.hoisted(() => vi.fn());
const list = vi.hoisted(() => vi.fn());
vi.mock('@lobehub/ui', async (original) => ({
  ...(await original<object>()),
  confirmModal: confirm,
}));
vi.mock('@/services/deviceKey', () => ({
  deviceKeyService: { getMasterKey, getTagStyle: async () => '', list },
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const device = (name: string, level: string, quantumResistant = false) => ({
  encryptionKey: 'encryption key',
  encryptionKeySignature: 'signature',
  level,
  name,
  platform: 'darwin',
  publicKey: `key of ${name}`,
  quantumResistant,
  registeredAt: 0,
  securityCode: `code of ${name}`,
});
const show = (props: ComponentProps<typeof RegisteredDevices>) =>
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
    getMasterKey.mockResolvedValue(account());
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

  it('should give the master key only after the codes were compared', async () => {
    const waits = device('laptop', 'hardware');
    const old = { ...device('tower', 'hardware'), encryptionKey: '' };
    list.mockResolvedValue([device('has', 'hardware'), waits, old]);
    getMasterKey.mockResolvedValue(account('key of has'));
    const onShare = vi.fn();
    show({ onShare, others: true });

    // One button: one device has it, and one cannot be given it yet.
    fireEvent.click(await screen.findByText('deviceSecurity.masterKey.share.action'));
    expect(onShare).not.toHaveBeenCalled();
    const { content, onOk } = confirm.mock.calls[0][0];
    render(content);
    expect(screen.getAllByText('code of laptop')).toHaveLength(2);
    onOk();
    expect(onShare).toHaveBeenCalledWith(waits);
  });

  it('should not offer to give a master key that this computer does not have', async () => {
    list.mockResolvedValue([device('laptop', 'hardware')]);
    getMasterKey.mockResolvedValue(account('key of has'));
    show({ others: true });
    await waitFor(() =>
      expect(screen.getByText(/deviceSecurity.masterKey.device.waits/)).toBeTruthy(),
    );
    expect(screen.queryByText('deviceSecurity.masterKey.share.action')).toBeNull();
  });
});
