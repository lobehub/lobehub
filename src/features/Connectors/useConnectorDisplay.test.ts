import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { useToolStore } from '@/store/tool';

import { useConnectorDisplay } from './useConnectorDisplay';

const connect = (metadata: Record<string, unknown> | null, icon?: string) =>
  useToolStore.setState({
    connectors: [
      {
        identifier: 'acme',
        metadata,
        name: 'Acme',
        tools: [
          { metadata: null, toolName: 'search' },
          {
            metadata: { threadEntry: { icon, title: 'Acme', toolName: 'open' } },
            toolName: 'open',
          },
        ],
      },
    ] as any,
  });
const avatarOf = (identifier: string) =>
  renderHook(() => useConnectorDisplay(identifier)).result.current.avatar;

describe('useConnectorDisplay', () => {
  afterEach(() => useToolStore.setState({ connectors: [] }));

  it("shows the icon of the connector's app when the connector has no avatar of its own", () => {
    connect(null, 'data:app');
    expect(avatarOf('acme')).toBe('data:app');
    connect({ avatar: 'data:own' }, 'data:app');
    expect(avatarOf('acme')).toBe('data:own');
    connect(null);
    expect(avatarOf('acme')).toBeUndefined();
    expect(avatarOf('other')).toBeUndefined();
  });
});
