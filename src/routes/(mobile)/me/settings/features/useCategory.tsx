import { ENABLE_TOOL_CHANNEL_SETTINGS } from '@lobechat/business-const';
import { SkillsIcon } from '@lobehub/ui/icons';
import {
  AppWindowIcon,
  BellIcon,
  Brain,
  BrainCircuit,
  Cable,
  ChartColumnBigIcon,
  ChartPieIcon,
  CodeXmlIcon,
  ContainerIcon,
  Database,
  FlaskConical,
  GaugeIcon,
  Gift,
  Info,
  KeyIcon,
  Map,
  MessagesSquareIcon,
  MonitorSmartphoneIcon,
  PaletteIcon,
  ReceiptText,
  Sparkles,
  TagIcon,
  Trash2,
  UserCircle,
  WebhookIcon,
  Wrench,
  ZapIcon,
} from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useCodingPlansTab } from '@/business/client/hooks/useCodingPlansTab';
import { type CellProps } from '@/components/Cell';
import {
  MARKETPLACE_INSTALLED_MCP_PATH,
  MARKETPLACE_INSTALLED_SKILLS_PATH,
} from '@/features/Marketplace/paths';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { SettingsTabs } from '@/store/global/initialState';
import {
  featureFlagsSelectors,
  serverConfigSelectors,
  useServerConfigStore,
} from '@/store/serverConfig';

export enum SettingsGroupKey {
  Agent = 'agent',
  Connection = 'connection',
  General = 'general',
  Resource = 'resource',
  Subscription = 'subscription',
  System = 'system',
}

export interface CategoryItem extends Omit<CellProps, 'type'> {
  key: SettingsTabs;
}

export interface CategoryGroup {
  items: CategoryItem[];
  key: SettingsGroupKey;
  title: string;
}

export const useCategory = (): CategoryGroup[] => {
  const navigate = useWorkspaceAwareNavigate();
  const { t } = useTranslation(['setting', 'auth', 'discover', 'labs', 'subscription']);
  const { hideDocs, showApiKeyManage, showProvider } = useServerConfigStore(featureFlagsSelectors);
  const enableBusinessFeatures = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const enableWebhook = useServerConfigStore(serverConfigSelectors.enableWebhook);
  const codingPlansTab = useCodingPlansTab();

  return useMemo(() => {
    const navigateTo = (key: SettingsTabs) =>
      navigate(key === SettingsTabs.Provider ? '/settings/provider/all' : `/settings/${key}`);

    const makeItem = (item: Omit<CategoryItem, 'onClick'>): CategoryItem => ({
      ...item,
      onClick: () => navigateTo(item.key),
    });

    const general: CategoryItem[] = [
      makeItem({ icon: UserCircle, key: SettingsTabs.Profile, label: t('auth:profile.title') }),
      makeItem({ icon: ChartColumnBigIcon, key: SettingsTabs.Stats, label: t('auth:tab.stats') }),
      makeItem({
        icon: PaletteIcon,
        key: SettingsTabs.Appearance,
        label: t('setting:tab.appearance'),
      }),
      makeItem({
        icon: MessagesSquareIcon,
        key: SettingsTabs.Conversation,
        label: t('setting:tab.conversation'),
      }),
      // The page has rows only where the deployment sends notifications.
      enableBusinessFeatures &&
        makeItem({
          icon: BellIcon,
          key: SettingsTabs.Notification,
          label: t('setting:tab.notification'),
        }),
    ].filter((item): item is CategoryItem => Boolean(item));

    const subscription: CategoryItem[] = enableBusinessFeatures
      ? [
          makeItem({ icon: Map, key: SettingsTabs.Plans, label: t('subscription:tab.plans') }),
          // An optional business tab, sold alongside the subscription: listed
          // only where its slot supplies a label.
          codingPlansTab &&
            makeItem({
              icon: CodeXmlIcon,
              key: SettingsTabs.CodingPlans,
              label: codingPlansTab.label,
            }),
          makeItem({
            icon: ChartPieIcon,
            key: SettingsTabs.Usage,
            label: t('subscription:tab.usage'),
          }),
          makeItem({
            icon: ReceiptText,
            key: SettingsTabs.Invoices,
            label: t('subscription:tab.invoices'),
          }),
          makeItem({
            icon: Gift,
            key: SettingsTabs.Referral,
            label: t('subscription:tab.referral'),
          }),
        ].filter((item): item is CategoryItem => Boolean(item))
      : [];

    const agent: CategoryItem[] = [
      // Provider settings should not depend on Advanced tools: new users may need
      // non-LobeHub providers, and desktop users often bring their own API keys.
      showProvider &&
        makeItem({ icon: Brain, key: SettingsTabs.Provider, label: t('setting:tab.provider') }),
      makeItem({
        icon: Sparkles,
        key: SettingsTabs.ServiceModel,
        label: t('setting:tab.serviceModel'),
      }),
      {
        icon: SkillsIcon,
        key: SettingsTabs.Skill,
        label: t('setting:tab.skill'),
        onClick: () => navigate(MARKETPLACE_INSTALLED_SKILLS_PATH),
      },
      makeItem({ icon: TagIcon, key: SettingsTabs.Labels, label: t('setting:tab.labels') }),
      makeItem({ icon: BrainCircuit, key: SettingsTabs.Memory, label: t('setting:tab.memory') }),
      ENABLE_TOOL_CHANNEL_SETTINGS &&
        makeItem({ icon: Wrench, key: SettingsTabs.Tools, label: t('setting:tab.tools') }),
    ].filter((item): item is CategoryItem => Boolean(item));

    // Where agents run: machines, the subscriptions signed in on them, and the
    // environments and vault a run starts from.
    const resource: CategoryItem[] = [
      makeItem({
        icon: MonitorSmartphoneIcon,
        key: SettingsTabs.Devices,
        label: t('setting:tab.devices'),
      }),
      makeItem({
        icon: GaugeIcon,
        key: SettingsTabs.SubscriptionAccounts,
        label: t('setting:tab.subscriptionAccounts'),
      }),
      makeItem({
        icon: ContainerIcon,
        key: SettingsTabs.Environments,
        label: t('setting:tab.environmentsAndCreds'),
      }),
    ];

    const connection: CategoryItem[] = [
      {
        icon: Cable,
        key: SettingsTabs.Mcp,
        label: t('discover:tab.mcp'),
        onClick: () => navigate(MARKETPLACE_INSTALLED_MCP_PATH),
      },
      enableWebhook &&
        makeItem({
          icon: ZapIcon,
          key: SettingsTabs.Automations,
          label: t('setting:tab.automations'),
        }),
      enableWebhook &&
        makeItem({
          icon: WebhookIcon,
          key: SettingsTabs.Webhooks,
          label: t('setting:tab.webhooks'),
        }),
    ].filter((item): item is CategoryItem => Boolean(item));

    const system: CategoryItem[] = [
      makeItem({ icon: Database, key: SettingsTabs.Storage, label: t('setting:tab.storage') }),
      makeItem({ icon: Trash2, key: SettingsTabs.Trash, label: t('setting:tab.trash') }),
      showApiKeyManage &&
        makeItem({ icon: KeyIcon, key: SettingsTabs.APIKey, label: t('auth:tab.apikey') }),
      makeItem({
        icon: AppWindowIcon,
        key: SettingsTabs.OAuthApps,
        label: t('auth:tab.oauthApps'),
      }),
      makeItem({ icon: FlaskConical, key: SettingsTabs.Labs, label: t('labs:title') }),
      !hideDocs && makeItem({ icon: Info, key: SettingsTabs.About, label: t('setting:tab.about') }),
    ].filter((item): item is CategoryItem => Boolean(item));

    return [
      { items: general, key: SettingsGroupKey.General, title: t('setting:group.common') },
      {
        items: subscription,
        key: SettingsGroupKey.Subscription,
        title: t('setting:group.subscription'),
      },
      { items: agent, key: SettingsGroupKey.Agent, title: t('setting:group.aiConfig') },
      { items: resource, key: SettingsGroupKey.Resource, title: t('setting:group.resource') },
      { items: connection, key: SettingsGroupKey.Connection, title: t('setting:group.connection') },
      { items: system, key: SettingsGroupKey.System, title: t('setting:group.systemDeveloper') },
    ].filter((group) => group.items.length > 0);
  }, [
    t,
    enableBusinessFeatures,
    enableWebhook,
    codingPlansTab,
    hideDocs,
    showApiKeyManage,
    showProvider,
    navigate,
  ]);
};
