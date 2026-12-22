import { render } from '@testing-library/react';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useToolStore } from '@/store/tool';
import { initialState } from '@/store/tool/initialState';

import InstalledNav from './InstalledNav';
import { buildInstalledDetailPath } from './paths';

vi.mock('./Apps/ConnectedAppNav', () => ({ default: () => null }));
vi.mock('@/hooks/useFetchInstalledPlugins', () => ({ useFetchInstalledPlugins: () => ({}) }));
vi.mock('@/hooks/useActiveLocation', () => ({
  useActiveLocation: () => ({ pathname: '/acme/marketplace/mcp', search: '' }),
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => 'acme',
}));

afterEach(() => {
  useToolStore.setState({
    connectors: initialState.connectors,
    installedPlugins: initialState.installedPlugins,
  });
});

describe('buildInstalledDetailPath', () => {
  it('opens one installed item on its installed page', () => {
    expect(buildInstalledDetailPath('skill', 'skill_123', 'agent-skill')).toBe(
      '/marketplace/skill/installed?open=agent-skill%3Askill_123',
    );
    expect(buildInstalledDetailPath('mcp', 'acme:ci', 'mcp-connector')).toBe(
      '/marketplace/mcp/installed?open=mcp-connector%3Aacme%3Aci',
    );
  });
});

describe('buildInstalledDetailPath in a workspace', () => {
  // A private and a shared connector may share an identifier; without the tab
  // the installed page resolves the shared row.
  it('opens a private connector on the Private tab', () => {
    expect(buildInstalledDetailPath('mcp', 'acme', 'mcp-connector', 'private')).toBe(
      '/marketplace/mcp/installed?open=mcp-connector%3Aacme&visibility=private',
    );
  });

  it('opens a shared connector on the default (shared) tab', () => {
    expect(buildInstalledDetailPath('mcp', 'acme', 'mcp-connector', 'public')).toBe(
      '/marketplace/mcp/installed?open=mcp-connector%3Aacme',
    );
  });
});

it('keeps the connected apps collection in the sidebar and hides custom MCP when empty', () => {
  const view = render(createElement(MemoryRouter, null, createElement(InstalledNav)));
  expect(view.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/acme/marketplace/app?view=connected',
  ]);
});

it('lists user-added custom MCPs in the sidebar while ignoring marketplace MCPs', () => {
  useToolStore.setState({
    connectors: [
      {
        credentials: null,
        id: 'c_custom',
        identifier: 'my-custom-mcp',
        isEnabled: true,
        mcpConnectionType: 'http',
        mcpServerUrl: 'https://mcp.example.com',
        metadata: {},
        name: 'My Custom MCP',
        sourceType: 'custom',
        status: 'connected',
        tools: [],
        visibility: 'public',
      },
      {
        credentials: null,
        id: 'c_market',
        identifier: 'market-mcp',
        isEnabled: true,
        mcpConnectionType: 'http',
        mcpServerUrl: 'https://market.example.com',
        metadata: { marketplaceInstalled: true },
        name: 'Market MCP',
        sourceType: 'marketplace',
        status: 'connected',
        tools: [],
        visibility: 'public',
      },
    ],
    installedPlugins: [{ identifier: 'legacy-market', type: 'plugin' }],
  });

  const view = render(createElement(MemoryRouter, null, createElement(InstalledNav)));
  expect(view.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/acme/marketplace/app?view=connected',
    '/acme/marketplace/mcp/installed?open=mcp-connector%3Amy-custom-mcp',
  ]);
  expect(view.getByText('My Custom MCP')).toBeTruthy();
  expect(view.queryByText('Market MCP')).toBeNull();
});
