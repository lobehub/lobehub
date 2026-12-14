import type { DeviceListItem } from '@lobechat/types';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import DeviceOptionRow from '../DeviceOptionRow';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options?.name ? `${key}:${String(options.name)}` : key,
  }),
}));

// The hover card is its own surface; this suite is about the row.
vi.mock('../DeviceDetailPopover', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('@/components/UserAvatar', () => ({
  default: ({ avatar, name, title }: { avatar?: string | null; name?: string; title?: string }) => (
    <span data-avatar={avatar ?? ''} data-name={name ?? ''} data-testid={'enroller-avatar'}>
      {title}
    </span>
  ),
}));

const device = (overrides: Partial<DeviceListItem> = {}) =>
  ({
    channels: [{ connectedAt: '2026-12-04T00:00:00.000Z' }],
    deviceId: 'jp-node',
    enroller: {
      avatar: 'https://example.com/arvin.png',
      fullName: 'Arvin Xu',
      userId: 'user-arvin',
      username: 'arvinxx',
    },
    friendlyName: 'JP node',
    hostname: 'jp-node',
    online: true,
    platform: 'linux',
    scope: 'workspace',
    visibility: 'public',
    ...overrides,
  }) as unknown as DeviceListItem;

const renderRow = (props: Partial<Parameters<typeof DeviceOptionRow>[0]> = {}) => {
  const onSelect = vi.fn();
  render(
    <DeviceOptionRow
      active={false}
      device={device()}
      reconnecting={false}
      tags={[]}
      onReconnect={vi.fn()}
      onSelect={onSelect}
      {...props}
    />,
  );
  return { onSelect };
};

describe('DeviceOptionRow enroller avatar', () => {
  it("shows the enrolling member's avatar on a shared workspace row", () => {
    renderRow({ showEnroller: true });

    const avatar = screen.getByTestId('enroller-avatar');
    expect(avatar.dataset.avatar).toBe('https://example.com/arvin.png');
    expect(avatar.dataset.name).toBe('Arvin Xu');
    expect(avatar.textContent).toBe('workspaceSetting.devices.enrolledBy:Arvin Xu');
  });

  it('falls back to the username when the member has no full name', () => {
    renderRow({
      device: device({
        enroller: { avatar: null, fullName: null, userId: 'user-arvin', username: 'arvinxx' },
      }),
      showEnroller: true,
    });

    expect(screen.getByTestId('enroller-avatar').dataset.name).toBe('arvinxx');
  });

  it('picks the device when the avatar is clicked', () => {
    const { onSelect } = renderRow({ showEnroller: true });

    fireEvent.click(screen.getByTestId('enroller-avatar'));

    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  // The avatar column hugs the row's right edge; the picked row's check moves in
  // front of the avatar rather than pushing it inward.
  it('ends a picked row with the avatar, the check just before it', () => {
    renderRow({ active: true, showEnroller: true });

    const avatar = screen.getByTestId('enroller-avatar');
    const trailing = avatar.parentElement!;
    const row = trailing.parentElement!;
    expect(row.lastElementChild).toBe(trailing);
    expect(trailing.lastElementChild).toBe(avatar);
    expect(trailing.childElementCount).toBe(2);
  });

  it('ends a row that is not picked with the avatar and no placeholder after it', () => {
    renderRow({ showEnroller: true });

    const avatar = screen.getByTestId('enroller-avatar');
    const trailing = avatar.parentElement!;
    expect(trailing.parentElement!.lastElementChild).toBe(trailing);
    expect(trailing.childElementCount).toBe(1);
  });

  it('leaves the avatar off rows that do not ask for it', () => {
    renderRow();

    expect(screen.queryByTestId('enroller-avatar')).toBeNull();
  });

  it('draws nothing for a row with no enroller yet', () => {
    renderRow({ device: device({ enroller: null }), showEnroller: true });

    expect(screen.queryByTestId('enroller-avatar')).toBeNull();
  });
});
