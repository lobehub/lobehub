import { createElement } from 'react';

import { SettingsChunkSkeleton } from '@/components/Skeleton/Settings/Page';
import dynamic from '@/libs/next/dynamic';
import { SettingsTabs } from '@/store/global/initialState';

const loading = (_debugId: string) => () => createElement(SettingsChunkSkeleton);

export const componentMap = {
  [SettingsTabs.Advanced]: dynamic(() => import('../advanced'), {
    loading: loading('Settings > Advanced'),
  }),
  [SettingsTabs.Labs]: dynamic(() => import('../labs'), {
    loading: loading('Settings > Labs'),
  }),
  [SettingsTabs.Appearance]: dynamic(() => import('../appearance'), {
    loading: loading('Settings > Appearance'),
  }),
  [SettingsTabs.Conversation]: dynamic(() => import('../conversation'), {
    loading: loading('Settings > Conversation'),
  }),
  [SettingsTabs.Provider]: dynamic(() => import('../provider'), {
    loading: loading('Settings > Provider'),
  }),
  [SettingsTabs.ServiceModel]: dynamic(() => import('../service-model'), {
    loading: loading('Settings > ServiceModel'),
  }),
  [SettingsTabs.Memory]: dynamic(() => import('../memory'), {
    loading: loading('Settings > Memory'),
  }),
  [SettingsTabs.Notification]: dynamic(
    () => import('@/business/client/BusinessSettingPages/Notification'),
    {
      loading: loading('Settings > Notification'),
    },
  ),
  [SettingsTabs.About]: dynamic(() => import('../about'), {
    loading: loading('Settings > About'),
  }),
  [SettingsTabs.Hotkey]: dynamic(() => import('../hotkey'), {
    loading: loading('Settings > Hotkey'),
  }),
  [SettingsTabs.Proxy]: dynamic(() => import('../proxy'), {
    loading: loading('Settings > Proxy'),
  }),
  [SettingsTabs.SystemTools]: dynamic(() => import('../system-tools'), {
    loading: loading('Settings > SystemTools'),
  }),
  [SettingsTabs.Storage]: dynamic(() => import('../storage'), {
    loading: loading('Settings > Storage'),
  }),
  [SettingsTabs.Trash]: dynamic(() => import('../trash'), {
    loading: loading('Settings > Trash'),
  }),
  [SettingsTabs.Devices]: dynamic(() => import('../devices'), {
    loading: loading('Settings > Devices'),
  }),
  [SettingsTabs.AdvancedSecurity]: dynamic(() => import('../advanced-security'), {
    loading: loading('Settings > Advanced Security'),
  }),
  [SettingsTabs.Environments]: dynamic(() => import('../environments'), {
    loading: loading('Settings > Environments'),
  }),
  [SettingsTabs.SubscriptionAccounts]: dynamic(() => import('../subscription-accounts'), {
    loading: loading('Settings > Subscription Accounts'),
  }),
  [SettingsTabs.Labels]: dynamic(() => import('../labels'), {
    loading: loading('Settings > Labels'),
  }),
  // Profile related tabs
  [SettingsTabs.Profile]: dynamic(() => import('../profile'), {
    loading: loading('Settings > Profile'),
  }),
  [SettingsTabs.Stats]: dynamic(() => import('../stats'), {
    loading: loading('Settings > Stats'),
  }),
  [SettingsTabs.Usage]: dynamic(() => import('@/business/client/BusinessSettingPages/Usage'), {
    loading: loading('Settings > Usage'),
  }),
  [SettingsTabs.APIKey]: dynamic(() => import('../apikey'), {
    loading: loading('Settings > APIKey'),
  }),
  [SettingsTabs.OAuthApps]: dynamic(() => import('../oauth-apps'), {
    loading: loading('Settings > OAuthApps'),
  }),
  [SettingsTabs.Creds]: dynamic(() => import('../creds'), {
    loading: loading('Settings > Creds'),
  }),
  [SettingsTabs.Security]: dynamic(() => import('../security'), {
    loading: loading('Settings > Security'),
  }),
  [SettingsTabs.Automations]: dynamic(() => import('../automations'), {
    loading: loading('Settings > Automations'),
  }),
  [SettingsTabs.Webhooks]: dynamic(() => import('../webhooks'), {
    loading: loading('Settings > Webhooks'),
  }),
  [SettingsTabs.Tools]: dynamic(() => import('../tools'), {
    loading: loading('Settings > Tools'),
  }),

  [SettingsTabs.Plans]: dynamic(() => import('@/business/client/BusinessSettingPages/Plans'), {
    loading: loading('Settings > Plans'),
  }),
  [SettingsTabs.CodingPlans]: dynamic(
    () => import('@/business/client/BusinessSettingPages/CodingPlans'),
    {
      loading: loading('Settings > CodingPlans'),
    },
  ),
  [SettingsTabs.Credits]: dynamic(() => import('@/business/client/BusinessSettingPages/Credits'), {
    loading: loading('Settings > Credits'),
  }),
  [SettingsTabs.Billing]: dynamic(() => import('@/business/client/BusinessSettingPages/Billing'), {
    loading: loading('Settings > Billing'),
  }),
  [SettingsTabs.Invoices]: dynamic(
    () => import('@/business/client/BusinessSettingPages/Invoices'),
    {
      loading: loading('Settings > Invoices'),
    },
  ),
  [SettingsTabs.Referral]: dynamic(
    () => import('@/business/client/BusinessSettingPages/Referral'),
    {
      loading: loading('Settings > Referral'),
    },
  ),
};
