/**
 * @vitest-environment happy-dom
 */
import type { LobeToolCustomPlugin } from '@lobechat/types';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DevModalOAuthFields, DevModalOAuthPlan } from '@/features/PluginDevModal';
import { restoreConnector } from '@/store/tool/slices/connector/replaceConnector';

import CustomConnectorModal from './index';
import { saveOAuthConnectorEdit } from './oauthEdit';

const REDIRECT_URI = vi.hoisted(() => 'https://id.example.com/connector/callback');
const mocks = vi.hoisted(() => ({
  devModal: undefined as
    | undefined
    | {
        getOAuthPlan?: (fields: DevModalOAuthFields) => DevModalOAuthPlan;
        onSave?: (
          value: LobeToolCustomPlugin,
          ctx?: { oauthPopup?: Window | null },
        ) => Promise<void>;
        oauthRedirectUri?: string;
      },
  state: {
    connector: undefined as unknown,
    createConnector: vi.fn(),
    deleteConnector: vi.fn(),
    fetchConnectors: vi.fn(),
    getConnectorForEdit: vi.fn(),
    startConnectorOAuth: vi.fn(),
    syncConnectorTools: vi.fn(),
    uninstallCustomPlugin: vi.fn(),
    updateConnector: vi.fn(),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string } | string) =>
      typeof options === 'object' ? (options.defaultValue ?? _key) : (options ?? _key),
  }),
}));

vi.mock('@/store/tool', () => ({
  useToolStore: Object.assign(
    (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
    { getState: () => mocks.state },
  ),
}));

vi.mock('@/store/tool/slices/connector', () => ({
  connectorSelectors: {
    connectorById: () => (state: typeof mocks.state) => state.connector,
  },
}));

// The form itself is a heavy antd form; what matters here is the value the
// modal seeds it with.
vi.mock('@/features/PluginDevModal', () => ({
  default: (props: NonNullable<typeof mocks.devModal> & { value?: unknown }) => {
    mocks.devModal = props;
    return <div data-testid="seed">{JSON.stringify(props.value ?? null)}</div>;
  },
}));

vi.mock('@/store/tool/slices/connector/replaceConnector', () => ({
  restoreConnector: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/utils/connectorOAuth', () => ({ waitForConnectorOAuth: vi.fn() }));
vi.mock('./useConnectorRedirectUri', () => ({
  useConnectorRedirectUri: () => REDIRECT_URI,
}));
vi.mock('./oauthEdit', () => ({ saveOAuthConnectorEdit: vi.fn() }));

/**
 * The persisted list projection strips `mcpStdioConfig.env` and
 * `metadata.customHeaders` (see `withoutConnectorSecrets`). A row hydrated from
 * IndexedDB therefore has neither, and the edit form has to take them from the
 * protected `getForEdit` read — otherwise it seeds empty secret fields and
 * saving the apparently untouched form deletes them.
 */
describe('CustomConnectorModal edit pre-fill', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Exactly what a hydrated list row looks like: no stdio env, no headers.
    mocks.state.connector = {
      id: 'c1',
      identifier: 'my-mcp',
      mcpConnectionType: 'stdio',
      mcpServerUrl: null,
      metadata: { description: 'My MCP' },
      name: 'My MCP',
      sourceType: 'custom',
    };
    mocks.state.getConnectorForEdit.mockResolvedValue({
      credentials: null,
      mcpStdioConfig: { args: ['-y'], command: 'npx', env: { API_KEY: 'sk-live-secret' } },
      metadata: { customHeaders: { Authorization: 'Bearer header-secret' }, description: 'My MCP' },
      oidcConfig: null,
    });
  });

  it('seeds the stdio env and custom headers from the protected edit read', async () => {
    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    const seeded = JSON.parse(screen.getByTestId('seed').textContent!);
    expect(seeded.customParams.mcp.env).toEqual({ API_KEY: 'sk-live-secret' });
    expect(seeded.customParams.mcp.headers).toEqual({ Authorization: 'Bearer header-secret' });
    expect(seeded.customParams.mcp.command).toBe('npx');
    expect(seeded.customParams.name).toBe('My MCP');
  });

  it('seeds avatar from metadata on edit', async () => {
    mocks.state.getConnectorForEdit.mockResolvedValue({
      credentials: null,
      mcpStdioConfig: { args: ['-y'], command: 'npx' },
      metadata: { avatar: 'https://example.com/icon.png', description: 'My MCP' },
      oidcConfig: null,
    });

    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    const seeded = JSON.parse(screen.getByTestId('seed').textContent!);
    expect(seeded.customParams.avatar).toBe('https://example.com/icon.png');
    expect(seeded.customParams.description).toBe('My MCP');
  });

  it('falls back to the list row only when the edit read omits the field', async () => {
    mocks.state.connector = {
      ...(mocks.state.connector as object),
      mcpStdioConfig: { command: 'uvx', env: { LEGACY: 'from-row' } },
    };
    // `undefined` = an older read that does not ship the field at all.
    mocks.state.getConnectorForEdit.mockResolvedValue({
      credentials: null,
      metadata: undefined,
      oidcConfig: null,
    });

    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    const seeded = JSON.parse(screen.getByTestId('seed').textContent!);
    expect(seeded.customParams.mcp.env).toEqual({ LEGACY: 'from-row' });
  });

  // `null` from the protected read is the server confirming there is nothing —
  // not "field missing". A row cached by this browser can be older than the
  // connector (re-created or cleared in another session), so it must not
  // resurrect secrets that the read says are gone.
  it('treats an explicit null from the edit read as authoritative', async () => {
    mocks.state.connector = {
      ...(mocks.state.connector as object),
      metadata: { customHeaders: { Authorization: 'stale-header' }, description: 'Stale' },
      mcpStdioConfig: { command: 'uvx', env: { STALE: 'from-row' } },
    };
    mocks.state.getConnectorForEdit.mockResolvedValue({
      credentials: null,
      mcpStdioConfig: null,
      metadata: null,
      oidcConfig: null,
    });

    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    const seeded = JSON.parse(screen.getByTestId('seed').textContent!);
    expect(seeded.customParams.mcp.env).toBeUndefined();
    expect(seeded.customParams.mcp.command).toBeUndefined();
    expect(seeded.customParams.mcp.headers).toBeUndefined();
    expect(seeded.customParams.description).toBeUndefined();
  });
});

/**
 * Only a client the user registered by hand belongs in the Client ID field. A
 * client the server resolved itself (a Client ID Metadata Document URL or a
 * DCR-issued id) must stay out: saving the form would otherwise relabel it as
 * pre-registration — pinning the CIMD URL and dropping the DCR secret the form
 * never received.
 */
describe('CustomConnectorModal OAuth client pre-fill', () => {
  const seedFor = async (oidcConfig: Record<string, unknown>) => {
    mocks.state.connector = {
      id: 'c1',
      identifier: 'my-mcp',
      mcpConnectionType: 'http',
      mcpServerUrl: 'https://mcp.example.com/mcp',
      metadata: {},
      name: 'My MCP',
      sourceType: 'custom',
    };
    mocks.state.getConnectorForEdit.mockResolvedValue({
      credentials: null,
      mcpStdioConfig: null,
      metadata: {},
      oidcConfig,
    });

    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));
    return JSON.parse(screen.getByTestId('seed').textContent!).customParams.mcp.auth;
  };

  beforeEach(() => vi.clearAllMocks());

  it('shows a pre-registered client ID', async () => {
    const auth = await seedFor({ clientId: 'my-app', scheme: 'pre_registration' });
    expect(auth).toMatchObject({ clientId: 'my-app', type: 'oauth2' });
  });

  it.each([
    ['client_id_metadata_document', 'https://app.example.com/oauth/connector/client-metadata.json'],
    ['dcr', 'dcr-issued-id'],
  ])('leaves the field empty for a %s client', async (scheme, clientId) => {
    const auth = await seedFor({ clientId, scheme });
    expect(auth.type).toBe('oauth2');
    expect(auth.clientId).toBeUndefined();
  });
});

describe('CustomConnectorModal edit save', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.connector = {
      id: 'c1',
      identifier: 'my-mcp',
      mcpConnectionType: 'stdio',
      mcpServerUrl: null,
      metadata: { description: 'My MCP' },
      name: 'My MCP',
      sourceType: 'marketplace',
    };
    mocks.state.getConnectorForEdit.mockResolvedValue({
      credentials: null,
      mcpStdioConfig: { args: ['-y'], command: 'npx', env: { API_KEY: 'old' } },
      metadata: { description: 'My MCP' },
      oidcConfig: null,
    });
  });

  it('persists an edited stdio command and lists its tools again', async () => {
    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    await mocks.devModal!.onSave!({
      customParams: {
        mcp: { args: ['--port', '1'], command: ' uvx ', env: { API_KEY: 'new' }, type: 'stdio' },
      },
      identifier: 'my-mcp',
      type: 'customPlugin',
    });

    expect(mocks.state.updateConnector).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        mcpConnectionType: 'stdio',
        mcpStdioConfig: { args: ['--port', '1'], command: 'uvx', env: { API_KEY: 'new' } },
      }),
    );
    // The edited endpoint's list replaces the stored one
    expect(mocks.state.syncConnectorTools).toHaveBeenCalledWith('c1', {
      pruneMissingAutoTools: true,
    });
  });

  it('lists the tools of an edited HTTP endpoint again', async () => {
    mocks.state.connector = {
      ...(mocks.state.connector as object),
      mcpConnectionType: 'http',
      mcpServerUrl: 'https://old.example.com',
    };
    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    await mocks.devModal!.onSave!({
      customParams: { mcp: { type: 'http', url: 'https://new.example.com' } },
      identifier: 'my-mcp',
      type: 'customPlugin',
    });

    expect(mocks.state.updateConnector).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        mcpConnectionType: 'http',
        mcpServerUrl: 'https://new.example.com',
      }),
    );
    // The edited endpoint's list replaces the stored one
    expect(mocks.state.syncConnectorTools).toHaveBeenCalledWith('c1', {
      pruneMissingAutoTools: true,
    });
  });

  // Its old tools would otherwise stay callable against the endpoint the edit stored
  it('puts the connector back when the edited stdio command lists no tools', async () => {
    const failure = new Error('spawn not-a-command ENOENT');
    mocks.state.syncConnectorTools.mockRejectedValueOnce(failure);
    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    await expect(
      mocks.devModal!.onSave!({
        customParams: { mcp: { command: 'not-a-command', type: 'stdio' } },
        identifier: 'my-mcp',
        type: 'customPlugin',
      }),
    ).rejects.toBe(failure);

    expect(mocks.state.updateConnector).toHaveBeenCalled();
    expect(restoreConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        mcpStdioConfig: { args: ['-y'], command: 'npx', env: { API_KEY: 'old' } },
      }),
      expect.any(Function),
    );
  });

  // Stored before its popup opens: the helper undoes it when authorization fails
  it('authorizes an OAuth edit through the helper that can undo it', async () => {
    mocks.state.connector = {
      ...(mocks.state.connector as object),
      mcpConnectionType: 'http',
      mcpServerUrl: 'https://old.example.com',
    };
    const popup = { close: vi.fn() };
    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    await mocks.devModal!.onSave!(
      {
        customParams: {
          mcp: { auth: { type: 'oauth2' }, type: 'http', url: 'https://new.example.com' },
        },
        identifier: 'my-mcp',
        type: 'customPlugin',
      },
      { oauthPopup: popup as unknown as Window },
    );

    expect(saveOAuthConnectorEdit).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        credentials: null,
        mcpServerUrl: 'https://new.example.com',
        oidcConfig: expect.objectContaining({ scheme: 'dcr' }),
      }),
      popup,
      expect.any(Function),
    );
    expect(mocks.state.updateConnector).not.toHaveBeenCalled();
    expect(mocks.state.syncConnectorTools).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalled();
  });

  it('persists a renamed display name, description and avatar without re-syncing tools when connection is unchanged', async () => {
    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    await mocks.devModal!.onSave!({
      customParams: {
        avatar: ' https://example.com/new.png ',
        description: ' Updated description ',
        mcp: { args: ['-y'], command: 'npx', env: { API_KEY: 'old' }, type: 'stdio' },
        name: ' 我的新 MCP ',
      },
      identifier: 'my-mcp',
      type: 'customPlugin',
    });

    expect(mocks.state.updateConnector).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        metadata: {
          avatar: 'https://example.com/new.png',
          description: 'Updated description',
        },
        name: '我的新 MCP',
      }),
    );
    expect(mocks.state.syncConnectorTools).not.toHaveBeenCalled();
  });

  it('falls back to identifier when display name is cleared on edit', async () => {
    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));

    await mocks.devModal!.onSave!({
      customParams: {
        avatar: '   ',
        description: '',
        mcp: { args: ['-y'], command: 'npx', env: { API_KEY: 'old' }, type: 'stdio' },
        name: '   ',
      },
      identifier: 'my-mcp',
      type: 'customPlugin',
    });

    expect(mocks.state.updateConnector).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        metadata: {},
        name: 'my-mcp',
      }),
    );
    expect(mocks.state.syncConnectorTools).not.toHaveBeenCalled();
  });
});

/**
 * Editing a connected OAuth connector used to open the authorization window on
 * every save and re-send `{ clientId: undefined, scheme: 'dcr' }`, replacing the
 * resolved client. With several accounts that cost every account its tokens.
 */
describe('CustomConnectorModal OAuth on save', () => {
  const URL = 'https://mail.example.com/mcp';
  const oauthValue = (url = URL): LobeToolCustomPlugin =>
    ({
      customParams: { mcp: { auth: { type: 'oauth2' }, type: 'http', url } },
      identifier: 'mail',
      type: 'customPlugin',
    }) as LobeToolCustomPlugin;

  const openEdit = async (accountCount: number) => {
    mocks.state.connector = {
      authKind: 'oauth2',
      id: 'c1',
      identifier: 'mail',
      links: Array.from({ length: accountCount }, (_, i) => ({ id: `lnk_${i}`, name: `A${i}` })),
      mcpConnectionType: 'http',
      mcpServerUrl: URL,
      metadata: {},
      name: 'Mail',
      sourceType: 'custom',
    };
    mocks.state.getConnectorForEdit.mockResolvedValue({
      credentials: null,
      mcpStdioConfig: null,
      metadata: {},
      oidcConfig: { clientId: 'dcr-issued-id', scheme: 'dcr' },
    });
    render(<CustomConnectorModal open connectorId="c1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('seed').textContent).not.toBe('null'));
    return mocks.devModal!;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.startConnectorOAuth.mockResolvedValue('https://auth.example.com/authorize');
  });

  it('saves an untouched connector in place, keeping its client and accounts', async () => {
    const modal = await openEdit(2);

    expect(modal.getOAuthPlan!({ url: URL })).toEqual({
      authorize: false,
      notice: { text: 'connector.account.editKeepsAccounts', type: 'info' },
    });

    await modal.onSave!(oauthValue());

    const patch = mocks.state.updateConnector.mock.calls[0][1];
    expect(patch).not.toHaveProperty('oidcConfig');
    expect(patch).not.toHaveProperty('credentials');
    expect(saveOAuthConnectorEdit).not.toHaveBeenCalled();
  });

  it('authorizes again, with a fresh client, when the server URL changed', async () => {
    const modal = await openEdit(2);
    const next = 'https://other.example.com/mcp';

    expect(modal.getOAuthPlan!({ url: next })).toEqual({
      authorize: true,
      notice: { text: 'connector.account.editDropsAccounts', type: 'warning' },
    });

    await modal.onSave!(oauthValue(next), { oauthPopup: null });

    expect(saveOAuthConnectorEdit).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({
        credentials: null,
        mcpServerUrl: next,
        oidcConfig: expect.objectContaining({ scheme: 'dcr' }),
      }),
      null,
      expect.any(Function),
    );
  });

  it('authorizes a connector that has no account yet', async () => {
    const modal = await openEdit(0);

    expect(modal.getOAuthPlan!({ url: URL })).toEqual({ authorize: true });

    await modal.onSave!(oauthValue(), { oauthPopup: null });
    expect(saveOAuthConnectorEdit).toHaveBeenCalledWith(
      'c1',
      expect.any(Object),
      null,
      expect.any(Function),
    );
  });
});

describe('CustomConnectorModal create visibility', () => {
  const save = () =>
    mocks.devModal!.onSave!({
      customParams: { mcp: { auth: { type: 'none' }, type: 'http', url: 'https://mcp.example' } },
      identifier: 'my-notion',
    } as LobeToolCustomPlugin);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.connector = undefined;
    mocks.state.createConnector.mockResolvedValue({ id: 'new-id', isNew: true });
    mocks.state.syncConnectorTools.mockResolvedValue(undefined);
  });

  it("adds the connector as the caller's private one from the Private tab", async () => {
    render(<CustomConnectorModal open visibility={'private'} onClose={() => {}} />);
    await save();

    expect(mocks.state.createConnector).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: 'my-notion', visibility: 'private' }),
    );
  });

  it('leaves the visibility to the server everywhere else (the shared pool)', async () => {
    for (const visibility of [undefined, 'public'] as const) {
      mocks.state.createConnector.mockClear();
      const { unmount } = render(
        <CustomConnectorModal open visibility={visibility} onClose={() => {}} />,
      );
      await save();

      expect(mocks.state.createConnector.mock.calls[0][0]).not.toHaveProperty('visibility');
      unmount();
    }
  });

  it('uses customParams.name, description and avatar when creating a custom connector', async () => {
    render(<CustomConnectorModal open onClose={() => {}} />);
    await mocks.devModal!.onSave!({
      customParams: {
        avatar: ' https://example.com/icon.png ',
        description: ' Team docs search ',
        mcp: { auth: { type: 'none' }, type: 'http', url: 'https://mcp.example' },
        name: ' 团队文档 MCP ',
      },
      identifier: 'team-docs',
      type: 'customPlugin',
    });

    expect(mocks.state.createConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: 'team-docs',
        metadata: {
          avatar: 'https://example.com/icon.png',
          description: 'Team docs search',
        },
        name: '团队文档 MCP',
      }),
    );
  });

  it('stores the redirect URI it shows with a client ID the user enters', async () => {
    mocks.state.createConnector.mockResolvedValue('c1');
    render(<CustomConnectorModal open onClose={() => {}} />);
    expect(mocks.devModal!.oauthRedirectUri).toBe(REDIRECT_URI);
    const save = (auth: object) =>
      mocks.devModal!.onSave!({
        customParams: { mcp: { auth, type: 'http', url: 'https://mcp.example' } },
        identifier: 'team-docs',
        type: 'customPlugin',
      } as LobeToolCustomPlugin);

    await save({ clientId: 'mine', type: 'oauth2' });
    expect(mocks.state.createConnector.mock.lastCall![0].oidcConfig).toMatchObject({
      clientId: 'mine',
      redirectUri: REDIRECT_URI,
    });

    // The server registers a client itself, and decides with which address.
    await save({ type: 'oauth2' });
    expect(mocks.state.createConnector.mock.lastCall![0].oidcConfig.redirectUri).toBeUndefined();
  });
});
