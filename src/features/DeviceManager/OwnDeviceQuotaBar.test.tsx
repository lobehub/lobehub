import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import OwnDeviceQuotaBar from './OwnDeviceQuotaBar';

const mocks = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock('@/libs/swr', () => ({ useClientDataSWR: () => ({ data: mocks.data }) }));
vi.mock('@/services/device', () => ({ deviceService: { getOwnDeviceQuota: vi.fn() } }));
vi.mock('@/business/client/features/OwnDeviceLimitUpgrade', () => ({
  default: ({ scope }: { scope: string }) => <button>upgrade:{scope}</button>,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: { count?: number; limit?: number }) =>
      o ? `${key}(${o.count}/${o.limit})` : key,
  }),
}));

beforeEach(() => {
  mocks.data = undefined;
});

describe('OwnDeviceQuotaBar', () => {
  it('renders nothing where no limit applies', () => {
    mocks.data = { count: 3, limit: null };
    const { container } = render(<OwnDeviceQuotaBar listedCount={3} scope={'personal'} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows usage without an upgrade while there is room', () => {
    mocks.data = { count: 1, limit: 2 };
    render(<OwnDeviceQuotaBar listedCount={1} scope={'personal'} />);
    expect(screen.getByText('devices.ownQuota.usage(1/2)')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers the upgrade for the pool that is full', () => {
    mocks.data = { count: 5, limit: 5 };
    render(<OwnDeviceQuotaBar listedCount={5} scope={'workspace'} />);
    expect(screen.getByText('devices.ownQuota.workspaceUsage(5/5)')).toBeInTheDocument();
    expect(screen.getByText('devices.ownQuota.full')).toBeInTheDocument();
    expect(screen.getByRole('button')).toHaveTextContent('upgrade:workspace');
  });
});
