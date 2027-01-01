import { cleanup, renderHook } from '@testing-library/react';
import { type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mapFeatureFlagsEnvToState } from '@/config/featureFlags';
import {
  MARKETPLACE_INSTALLED_MCP_PATH,
  MARKETPLACE_INSTALLED_SKILLS_PATH,
} from '@/features/Marketplace/paths';
import { SettingsTabs } from '@/store/global/initialState';
import { initServerConfigStore, Provider } from '@/store/serverConfig/store';
import { useUserStore } from '@/store/user';

import { SettingsGroupKey, useCategory } from './useCategory';

const mocks = vi.hoisted(() => ({ codingPlans: false }));

vi.mock('@/business/client/hooks/useCodingPlansTab', () => ({
  useCodingPlansTab: () => (mocks.codingPlans ? { label: 'Business tab' } : null),
}));

vi.hoisted(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: vi.fn(() => null),
      removeItem: vi.fn(),
      setItem: vi.fn(),
    },
  });
});

const createWrapper = (
  showProvider: boolean,
  enableBusinessFeatures = false,
  enhancedAccountSecurity = false,
) => {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <Provider
      createStore={() =>
        initServerConfigStore({
          serverConfig: { aiProvider: {}, enableBusinessFeatures, telemetry: {} },
          serverConfigInit: true,
          featureFlags: {
            ...mapFeatureFlagsEnvToState({
              enhanced_account_security: enhancedAccountSecurity,
              provider_settings: true,
            }),
            showProvider,
          },
        })
      }
    >
      {children}
    </Provider>
  );

  return Wrapper;
};

const getItemKeys = () => {
  const { result } = renderHook(() => useCategory(), {
    wrapper: createWrapper(true),
  });

  return result.current.flatMap((group) => group.items.map((item) => item.key));
};

const initialUserStoreState = useUserStore.getState();

afterEach(() => {
  cleanup();
  mocks.codingPlans = false;
  useUserStore.setState(initialUserStoreState, true);
});

describe('settings useCategory', () => {
  it('splits business groups into the account set and the personal space set', () => {
    const { result } = renderHook(() => useCategory(), {
      wrapper: createWrapper(true, true),
    });

    const groupKeys = (key: SettingsGroupKey) =>
      result.current.find((group) => group.key === key)?.items.map((item) => item.key);

    expect(result.current.map((group) => [group.key, group.scope])).toEqual([
      [SettingsGroupKey.Account, 'account'],
      [SettingsGroupKey.Subscription, 'space'],
      [SettingsGroupKey.Agent, 'space'],
      [SettingsGroupKey.Resource, 'space'],
      [SettingsGroupKey.Connection, 'space'],
      [SettingsGroupKey.Data, 'space'],
      // Low-frequency, so it closes the personal sidebar's one list.
      [SettingsGroupKey.System, 'account'],
    ]);

    // Account settings follow the user across spaces.
    expect(groupKeys(SettingsGroupKey.Account)).toEqual([
      SettingsTabs.Profile,
      SettingsTabs.Appearance,
      SettingsTabs.Conversation,
      SettingsTabs.Hotkey,
      SettingsTabs.Notification,
    ]);
    // Memory settings are one entry of the Agent group, not a section of memory pages.
    expect(groupKeys(SettingsGroupKey.Agent)?.at(-1)).toBe(SettingsTabs.Memory);
    // Diagnostics is desktop-only.
    expect(groupKeys(SettingsGroupKey.System)).toEqual([SettingsTabs.Labs, SettingsTabs.About]);

    // The personal subscription is the personal space's, like a workspace's.
    // Invoices live as a tab inside Usage & balance; Referral rewards sit under Plans & billing.
    expect(groupKeys(SettingsGroupKey.Subscription)).toEqual([
      SettingsTabs.Plans,
      SettingsTabs.Usage,
      SettingsTabs.Referral,
    ]);
    expect(groupKeys(SettingsGroupKey.Connection)).toEqual([
      SettingsTabs.Mcp,
      SettingsTabs.Automations,
      SettingsTabs.Webhooks,
    ]);
    expect(groupKeys(SettingsGroupKey.Data)).toEqual([
      SettingsTabs.Stats,
      SettingsTabs.Storage,
      SettingsTabs.Trash,
      SettingsTabs.OAuthApps,
    ]);

    // Every tab has exactly one home.
    const allItems = result.current.flatMap((group) => group.items);
    const allKeys = allItems.map((item) => item.key);
    expect(new Set(allKeys).size).toBe(allKeys.length);

    // Skills and MCP act as outbound shortcuts into Plugins.
    expect(allItems.find((item) => item.key === SettingsTabs.Skill)).toMatchObject({
      external: true,
      href: MARKETPLACE_INSTALLED_SKILLS_PATH,
    });
    expect(allItems.find((item) => item.key === SettingsTabs.Mcp)).toMatchObject({
      external: true,
      href: MARKETPLACE_INSTALLED_MCP_PATH,
    });

    // Entries that moved out of settings must not come back as settings tabs:
    // Messenger left settings, and credentials share the Environments page.
    for (const removed of ['messenger', 'integrations', SettingsTabs.Creds])
      expect(allKeys).not.toContain(removed);
    expect(getItemKeys()).not.toContain(SettingsTabs.Connector);

    // The sandbox drives moved to Docs → Sandbox Storage; settings keep only the
    // environment definitions.
    const keys = groupKeys(SettingsGroupKey.Resource);
    expect(keys).toContain(SettingsTabs.Environments);
    // Credentials share the Environments page: one entry for what a run starts
    // from and the secrets it reads.
    expect(keys).not.toContain(SettingsTabs.Creds);
    expect(keys).not.toContain('drive');
  });

  it('lists the business tab right after Plans, labelled by its slot, only where the slot supplies it', () => {
    const groupItems = (key: SettingsGroupKey) =>
      renderHook(() => useCategory(), { wrapper: createWrapper(true, true) }).result.current.find(
        (group) => group.key === key,
      )?.items;

    expect(groupItems(SettingsGroupKey.Subscription)?.map((item) => item.key)).not.toContain(
      SettingsTabs.CodingPlans,
    );

    mocks.codingPlans = true;
    const items = groupItems(SettingsGroupKey.Subscription);
    expect(items?.map((item) => item.key)).toEqual([
      SettingsTabs.Plans,
      SettingsTabs.CodingPlans,
      SettingsTabs.Usage,
      SettingsTabs.Referral,
    ]);
    expect(items?.find((item) => item.key === SettingsTabs.CodingPlans)?.label).toBe(
      'Business tab',
    );
    expect(groupItems(SettingsGroupKey.Resource)?.map((item) => item.key)).toEqual([
      SettingsTabs.Devices,
      SettingsTabs.SubscriptionAccounts,
      SettingsTabs.Environments,
    ]);
  });

  it('lists Enhanced account security with the account only while its flag is on', () => {
    const accountKeys = (enhancedAccountSecurity: boolean) =>
      renderHook(() => useCategory(), {
        wrapper: createWrapper(true, true, enhancedAccountSecurity),
      })
        .result.current.find((group) => group.key === SettingsGroupKey.Account)
        ?.items.map((item) => item.key);

    expect(accountKeys(false)).not.toContain(SettingsTabs.EnhancedSecurity);
    expect(accountKeys(true)?.at(-1)).toBe(SettingsTabs.EnhancedSecurity);
  });

  it('keeps Provider and hides Messenger and OAuth Apps by default', () => {
    const keys = getItemKeys();

    expect(keys).not.toContain('messenger');
    expect(keys).toContain(SettingsTabs.Provider);
  });

  it('hides Provider when provider settings are disabled', () => {
    const { result } = renderHook(() => useCategory(), {
      wrapper: createWrapper(false),
    });

    const keys = result.current.flatMap((group) => group.items.map((item) => item.key));

    expect(keys).not.toContain(SettingsTabs.Provider);
  });

  const renderWithApiKeyFlag = (showApiKeyManage: boolean) =>
    renderHook(() => useCategory(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <Provider
          createStore={() =>
            initServerConfigStore({
              featureFlags: { ...mapFeatureFlagsEnvToState({}), showApiKeyManage },
              serverConfig: { aiProvider: {}, telemetry: {} },
            })
          }
        >
          {children}
        </Provider>
      ),
    }).result.current.flatMap((group) => group.items.map((item) => item.key));

  it('lists API Key once when the deployment enables it', () => {
    expect(renderWithApiKeyFlag(true).filter((key) => key === SettingsTabs.APIKey)).toHaveLength(1);
  });

  // The retired Advanced Tools switch used to reveal API Key past the
  // deployment flag; a value still stored for it must not.
  it('hides API Key when the deployment disables it, even with the retired switch stored', () => {
    useUserStore.setState({
      settings: { general: { isDevMode: true } },
    } as unknown as Parameters<typeof useUserStore.setState>[0]);

    expect(renderWithApiKeyFlag(false)).not.toContain(SettingsTabs.APIKey);
  });

  // Diagnostics (route key `advanced`) holds only desktop rows; the global
  // Gateway Mode switch moved to each agent, so the web never lists it.
  it('does not list Diagnostics on the web, even when gateway mode is available', () => {
    const keysWithGateway = (enableGatewayMode: boolean) =>
      renderHook(() => useCategory(), {
        wrapper: ({ children }: { children: ReactNode }) => (
          <Provider
            createStore={() =>
              initServerConfigStore({
                featureFlags: mapFeatureFlagsEnvToState({}),
                serverConfig: { aiProvider: {}, enableGatewayMode, telemetry: {} },
              })
            }
          >
            {children}
          </Provider>
        ),
      }).result.current.flatMap((group) => group.items.map((item) => item.key));

    expect(keysWithGateway(false)).not.toContain(SettingsTabs.Advanced);
    expect(keysWithGateway(true)).not.toContain(SettingsTabs.Advanced);
  });

  it('always shows OAuth Apps in the space Data group', () => {
    const { result } = renderHook(() => useCategory(), {
      wrapper: createWrapper(true),
    });
    const dataGroup = result.current.find((group) => group.key === SettingsGroupKey.Data);
    const systemGroup = result.current.find((group) => group.key === SettingsGroupKey.System);

    expect(dataGroup?.scope).toBe('space');
    expect(dataGroup?.items.map((item) => item.key)).toContain(SettingsTabs.OAuthApps);
    expect(systemGroup?.items.map((item) => item.key)).not.toContain(SettingsTabs.OAuthApps);
  });
});

describe('settings useCategory automations', () => {
  const connectionKeys = () => {
    const Wrapper = ({ children }: { children: ReactNode }) => (
      <Provider
        createStore={() =>
          initServerConfigStore({
            featureFlags: mapFeatureFlagsEnvToState({}),
            serverConfig: { aiProvider: {}, telemetry: {} },
          })
        }
      >
        {children}
      </Provider>
    );
    const { result } = renderHook(() => useCategory(), { wrapper: Wrapper });

    return result.current
      .find((group) => group.key === SettingsGroupKey.Connection)
      ?.items.map((item) => item.key);
  };

  it('puts Runtime right under Agent, before Connection', () => {
    const Wrapper = ({ children }: { children: ReactNode }) => (
      <Provider
        createStore={() =>
          initServerConfigStore({
            featureFlags: mapFeatureFlagsEnvToState({}),
            serverConfig: { aiProvider: {}, telemetry: {} },
          })
        }
      >
        {children}
      </Provider>
    );
    const keys = renderHook(() => useCategory(), { wrapper: Wrapper }).result.current.map(
      (group) => group.key,
    );
    expect(keys.indexOf(SettingsGroupKey.Resource)).toBe(keys.indexOf(SettingsGroupKey.Agent) + 1);
    expect(keys.indexOf(SettingsGroupKey.Connection)).toBe(
      keys.indexOf(SettingsGroupKey.Resource) + 1,
    );
  });

  it('keeps Automations and Webhooks now that connectors live in the Marketplace', () => {
    const keys = connectionKeys() ?? [];

    expect(keys).not.toContain(SettingsTabs.Connector);
    expect(keys).not.toContain('integrations');
    expect(keys.indexOf(SettingsTabs.Webhooks)).toBe(keys.indexOf(SettingsTabs.Automations) + 1);
  });
});
