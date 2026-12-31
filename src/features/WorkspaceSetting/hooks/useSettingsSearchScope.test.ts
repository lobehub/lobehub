import { renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { useSettingsSearch } from '@/features/SettingsSearch';
import { SettingsTabs } from '@/store/global/initialState';
import { ServerConfigStoreProvider } from '@/store/serverConfig/Provider';
import { WorkspaceSettingsTabs } from '@/types/workspaceSettings';

import { type WorkspaceSettingCategoryGroup, WorkspaceSettingsGroupKey } from './useCategory';
import { useWorkspaceSettingsSearchScope } from './useSettingsSearchScope';

const memberGroups: WorkspaceSettingCategoryGroup[] = [
  {
    items: [
      { icon: null, key: WorkspaceSettingsTabs.Profile, label: 'Profile' },
      { icon: null, key: WorkspaceSettingsTabs.Conversation, label: 'Conversation' },
    ],
    key: WorkspaceSettingsGroupKey.Account,
    scope: 'account',
    title: 'Account',
  },
  {
    items: [
      { icon: null, key: WorkspaceSettingsTabs.Members, label: 'Members' },
      { icon: null, key: WorkspaceSettingsTabs.Stats, label: 'Statistics' },
      { icon: null, key: WorkspaceSettingsTabs.Notification, label: 'Notifications' },
    ],
    key: WorkspaceSettingsGroupKey.General,
    scope: 'space',
    title: 'Workspace',
  },
];

const adminGroups: WorkspaceSettingCategoryGroup[] = [
  ...memberGroups,
  {
    items: [
      { icon: null, key: WorkspaceSettingsTabs.Provider, label: 'AI Providers' },
      { icon: null, key: WorkspaceSettingsTabs.ServiceModel, label: 'Service Model' },
    ],
    key: WorkspaceSettingsGroupKey.Agent,
    scope: 'space',
    title: 'Agent',
  },
];

const search = (query: string, groups: WorkspaceSettingCategoryGroup[]) => {
  const { result } = renderHook(
    () => {
      const scope = useWorkspaceSettingsSearchScope('acme', groups);
      return useSettingsSearch(query, scope);
    },
    {
      wrapper: ({ children }: { children?: ReactNode }) =>
        createElement(ServerConfigStoreProvider, null, children),
    },
  );
  return result.current.results;
};

describe('workspace settings search scope', () => {
  it('links workspace-only tabs under the workspace slug', () => {
    expect(search('members', memberGroups)[0]).toMatchObject({
      url: '/acme/settings/members',
    });
  });

  it('matches the personal stats keywords on the workspace statistics tab', () => {
    expect(search('analytics', memberGroups).map((result) => result.url)).toContain(
      '/acme/settings/statistics',
    );
  });

  it('deep-links follow-up suggestions to the conversation row for members', () => {
    const urls = search('follow up', memberGroups).map((result) => result.url);

    expect(urls).toContain('/acme/settings/conversation#conversation-followUpAction');
    // Service Model is admin-only: hidden from the sidebar, so not searchable
    expect(urls.some((url) => url.includes('service-model'))).toBe(false);
  });

  it('sends admins searching follow-up only to conversation', () => {
    const urls = search('follow up', adminGroups).map((result) => result.url);

    expect(urls).toContain('/acme/settings/conversation#conversation-followUpAction');
    // The workspace Service Model page no longer renders these rows
    expect(urls.some((url) => url.includes('service-model'))).toBe(false);
  });

  it('keeps admin-only tabs searchable for admins', () => {
    const urls = search('prompt rewrite', adminGroups).map((result) => result.url);

    expect(urls).toContain('/acme/settings/service-model#service-model-advanced');
    expect(search('openai', adminGroups).map((result) => result.url)).toContain(
      '/acme/settings/provider/openai',
    );
  });

  it('sends balance and invoice searches to Usage when it holds them', () => {
    const billingGroups: WorkspaceSettingCategoryGroup[] = [
      ...adminGroups,
      {
        items: [
          {
            icon: null,
            key: WorkspaceSettingsTabs.Usage,
            label: 'Usage & balance',
            mergedTabs: [WorkspaceSettingsTabs.Credits, WorkspaceSettingsTabs.Invoices],
          },
        ],
        key: WorkspaceSettingsGroupKey.Subscription,
        scope: 'space',
        title: 'Subscription',
      },
    ];

    for (const query of ['balance', 'recharge', 'top up', 'invoices', 'receipt']) {
      const urls = search(query, billingGroups).map((result) => result.url);

      expect(urls).toContain('/acme/settings/usage');
      expect(urls).not.toContain('/acme/settings/credits');
      expect(urls).not.toContain('/acme/settings/invoices');
    }
  });

  it('keeps balance and invoice searches off a members-only Usage page', () => {
    const memberUsageGroups: WorkspaceSettingCategoryGroup[] = [
      ...memberGroups,
      {
        items: [{ icon: null, key: WorkspaceSettingsTabs.Usage, label: 'Usage' }],
        key: WorkspaceSettingsGroupKey.Subscription,
        scope: 'space',
        title: 'Subscription',
      },
    ];

    for (const query of ['balance', 'invoices']) {
      expect(search(query, memberUsageGroups).map((result) => result.url)).not.toContain(
        '/acme/settings/usage',
      );
    }
  });

  it('deep-links rows of a personal-only account tab into its personal page', () => {
    const groups: WorkspaceSettingCategoryGroup[] = [
      {
        items: [
          {
            href: '/settings/referral',
            icon: null,
            key: SettingsTabs.Referral,
            label: 'Referral',
          },
        ],
        key: WorkspaceSettingsGroupKey.Account,
        scope: 'account',
        title: 'Account',
      },
    ];

    expect(search('invite code', groups).map((result) => result.url)).toContain(
      '/settings/referral#referral-invite-code',
    );
  });

  it('keeps personal and workspace Notifications as two results', () => {
    const groups: WorkspaceSettingCategoryGroup[] = [
      {
        items: [
          {
            href: '/settings/notification',
            icon: null,
            key: SettingsTabs.Notification,
            label: 'Notifications',
          },
        ],
        key: WorkspaceSettingsGroupKey.Account,
        scope: 'account',
        title: 'Account',
      },
      {
        items: [{ icon: null, key: WorkspaceSettingsTabs.Notification, label: 'Notifications' }],
        key: WorkspaceSettingsGroupKey.General,
        scope: 'space',
        title: 'Workspace',
      },
    ];
    const urls = search('notification', groups).map((result) => result.url);

    expect(urls).toContain('/settings/notification');
    expect(urls).toContain('/acme/settings/notification');
  });

  it('indexes only the tab for workspace pages that differ from the personal ones', () => {
    const results = search('notification', memberGroups);

    expect(results.map((result) => result.key)).toContain(
      `tab-${WorkspaceSettingsGroupKey.General}-${WorkspaceSettingsTabs.Notification}`,
    );
    expect(results.some((result) => result.key.startsWith('item-notification'))).toBe(false);
  });
});
