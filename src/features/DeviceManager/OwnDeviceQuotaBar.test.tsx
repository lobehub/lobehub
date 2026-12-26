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
    const { container } = render(<OwnDeviceQuotaBar scope={'personal'} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing while there is room', () => {
    mocks.data = { count: 1, limit: 2 };
    const { container } = render(<OwnDeviceQuotaBar scope={'personal'} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows usage and offers the upgrade once the personal pool is full', () => {
    mocks.data = { count: 2, limit: 2 };
    render(<OwnDeviceQuotaBar scope={'personal'} />);
    expect(screen.getByText('devices.ownQuota.usage(2/2)')).toBeInTheDocument();
    expect(screen.getByText('devices.ownQuota.full')).toBeInTheDocument();
    expect(screen.getByRole('button')).toHaveTextContent('upgrade:personal');
  });

  it('shows usage and offers the upgrade once the workspace pool is full', () => {
    mocks.data = { count: 5, limit: 5 };
    render(<OwnDeviceQuotaBar scope={'workspace'} />);
    expect(screen.getByText('devices.ownQuota.workspaceUsage(5/5)')).toBeInTheDocument();
    expect(screen.getByText('devices.ownQuota.full')).toBeInTheDocument();
    expect(screen.getByRole('button')).toHaveTextContent('upgrade:workspace');
  });
});
