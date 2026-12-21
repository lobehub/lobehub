import { isDesktop } from '@lobechat/const';
import { Avatar } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import {
  AppWindowIcon,
  BellIcon,
  Brain,
  BrainCircuit,
  Building2,
  Cable,
  ChartColumnBigIcon,
  ChartPieIcon,
  CodeXmlIcon,
  ContainerIcon,
  CreditCard,
  Database,
  EthernetPort,
  FlaskConical,
  GaugeIcon,
  Gift,
  HandCoins,
  Info,
  KeyboardIcon,
  KeyIcon,
  Map,
  MessagesSquareIcon,
  MonitorSmartphoneIcon,
  PaletteIcon,
  ScrollText,
  Sparkles,
  Stethoscope,
  TagIcon,
  TerminalSquare,
  Trash2,
  Users,
  UsersRound,
  WebhookIcon,
  ZapIcon,
} from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { useCodingPlansTab } from '@/business/client/hooks/useCodingPlansTab';
import {
  MARKETPLACE_INSTALLED_MCP_PATH,
  MARKETPLACE_INSTALLED_SKILLS_PATH,
} from '@/features/Marketplace/paths';
import { type SettingsScope } from '@/features/SettingsSwitch/settingsScope';
import { usePermission } from '@/hooks/usePermission';
import { useElectronStore } from '@/store/electron';
import { electronSyncSelectors } from '@/store/electron/selectors';
import { SettingsTabs } from '@/store/global/initialState';
import {
  featureFlagsSelectors,
  serverConfigSelectors,
  useServerConfigStore,
} from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { labPreferSelectors, userProfileSelectors } from '@/store/user/selectors';
import { WorkspaceSettingsTabs } from '@/types/workspaceSettings';

export enum WorkspaceSettingsGroupKey {
  Account = 'account',
  Admin = 'admin',
  Agent = 'agent',
  Connection = 'connection',
  Data = 'data',
  General = 'general',
  Memory = 'memory',
  Resource = 'resource',
  Subscription = 'subscription',
  System = 'system',
}

/**
 * Account tabs that only exist as personal pages. The workspace account set
 * still lists them so the set is the same in every space; they open the
 * personal page through `href`.
 */
export type PersonalOnlyAccountTab =
  | SettingsTabs.Notification
  | SettingsTabs.Memory
  | SettingsTabs.Proxy
  | SettingsTabs.Referral
  | SettingsTabs.SystemTools;

export interface WorkspaceSettingCategoryItem {
  /** Marks a link that leaves settings (e.g. Plugins); renders an outbound cue. */
  external?: boolean;
  /** Set for a personal-only account tab or outbound shortcut: the full path it opens. */
  href?: string;
  icon: any;
  key: WorkspaceSettingsTabs | PersonalOnlyAccountTab;
  label: string;
  /**
   * Tabs whose content this page now holds, so settings search sends their
   * keywords here (Usage holding the balance for billing viewers).
   */
  mergedTabs?: readonly WorkspaceSettingsTabs[];
}

export interface WorkspaceSettingCategoryGroup {
  items: WorkspaceSettingCategoryItem[];
  key: WorkspaceSettingsGroupKey;
  /** Account settings follow the user; space settings belong to this workspace. */
  scope: SettingsScope;
  title: string;
}

export const useWorkspaceSettingCategory = (): WorkspaceSettingCategoryGroup[] => {
  const { t } = useTranslation('setting');
  const { t: tAuth } = useTranslation('auth');
  const { t: tDiscover } = useTranslation('discover');
  const { t: tLabs } = useTranslation('labs');
  const { t: tSubscription } = useTranslation('subscription');
  const slug = useActiveWorkspaceSlug();
  const { allowed: canManageWorkspace } = usePermission('manage_settings');
  const { allowed: canViewBilling } = usePermission('view_billing');
  // API keys act as the member who issued them, so the tab follows the same
  // member-level gate the server enforces: `API_KEY_*` is granted from Member
  // up, never to Viewer. Without this the tab leads to a list request that
  // immediately 403s.
  const { allowed: canCreateContent } = usePermission('create_content');
  const enableOAuthApps = useUserStore(labPreferSelectors.enableOAuthApps);
  const { hideDocs } = useServerConfigStore(featureFlagsSelectors);
  const enableWebhook = useServerConfigStore(serverConfigSelectors.enableWebhook);
  const enableBusinessFeatures = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const codingPlansTab = useCodingPlansTab();
  const [avatar, username] = useUserStore((s) => [
    userProfileSelectors.userAvatar(s),
    userProfileSelectors.nickName(s),
  ]);
  const remoteServerUrl = useElectronStore(electronSyncSelectors.remoteServerUrl);

  const avatarUrl = useMemo(() => {
    if (!avatar) return undefined;
    if (isDesktop && avatar.startsWith('/') && remoteServerUrl) {
      return remoteServerUrl + avatar;
    }
    return avatar;
  }, [avatar, remoteServerUrl]);

  return useMemo(
    () =>
      [
        // ── Account settings (profile / appearance / hotkeys / conversation)
        // follow the user, not the workspace. They are mirrored under the
        // workspace prefix so opening them never leaves the workspace; the
        // pages are the personal ones. The sidebar shows them as their own set.
        {
          items: [
            {
              icon: avatarUrl ? (
                <Avatar avatar={avatarUrl} shape={'square'} size={26} />
              ) : undefined,
              key: WorkspaceSettingsTabs.Profile,
              label: username || tAuth('tab.profile'),
            },
            {
              icon: PaletteIcon,
              key: WorkspaceSettingsTabs.Appearance,
              label: t('tab.appearance'),
            },
            {
              icon: KeyboardIcon,
              key: WorkspaceSettingsTabs.Hotkey,
              label: t('tab.hotkey'),
            },
            // Conversation preferences (reply language, chat assist, send key…)
            // act on the member's own chat surface, so every role configures
            // them here — the workspace Service Model page stays admin-only.
            {
              icon: MessagesSquareIcon,
              key: WorkspaceSettingsTabs.Conversation,
              label: t('tab.conversation'),
            },
            // Notification preferences and referral exist only as personal
            // pages; listing them keeps the account set the same in every
            // space. The workspace's own Notifications tab stays in the
            // Workspace group.
            (enableBusinessFeatures || isDesktop) && {
              href: `/settings/${SettingsTabs.Notification}`,
              icon: BellIcon,
              key: SettingsTabs.Notification,
              label: t('tab.notification'),
            },
            enableBusinessFeatures && {
              href: `/settings/${SettingsTabs.Referral}`,
              icon: Gift,
              key: SettingsTabs.Referral,
              label: tSubscription('tab.referral'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.Account,
          scope: 'account',
          title: t('group.profile'),
        },
        {
          items: [
            {
              icon: Building2,
              key: WorkspaceSettingsTabs.General,
              label: t('workspaceSetting.tab.general'),
            },
            {
              icon: Users,
              key: WorkspaceSettingsTabs.Members,
              label: t('workspaceSetting.tab.members'),
            },
            {
              icon: UsersRound,
              key: WorkspaceSettingsTabs.Teams,
              label: t('workspaceSetting.tab.teams'),
            },
            {
              icon: BellIcon,
              key: WorkspaceSettingsTabs.Notification,
              label: t('tab.notification'),
            },
            {
              icon: ChartColumnBigIcon,
              key: WorkspaceSettingsTabs.Stats,
              label: tAuth('tab.stats'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.General,
          scope: 'space',
          title: t('workspaceSetting.group.workspace'),
        },
        {
          items: [
            {
              icon: Map,
              key: WorkspaceSettingsTabs.Plans,
              label: tSubscription('tab.plans'),
            },
            // An optional business tab, sold alongside the subscription: listed
            // only where its slot supplies a label.
            codingPlansTab && {
              icon: CodeXmlIcon,
              key: WorkspaceSettingsTabs.CodingPlans,
              label: codingPlansTab.label,
            },
            // One entry for usage and balance, like personal settings:
            // `/:slug/settings/credits` redirects into it. The balance is
            // readable by Admin-or-higher, so members see plain usage; the
            // page keeps the money-moving controls (top-up, auto top-up)
            // behind the narrower subscription gate.
            canViewBilling
              ? {
                  icon: ChartPieIcon,
                  key: WorkspaceSettingsTabs.Usage,
                  label: tSubscription('tab.usage'),
                  mergedTabs: [WorkspaceSettingsTabs.Credits],
                }
              : {
                  icon: ChartPieIcon,
                  key: WorkspaceSettingsTabs.Usage,
                  label: t('tab.usage'),
                },
            // Spend governance (budget pools + member caps) — admin task,
            // same visibility gate as the other money pages.
            canViewBilling && {
              icon: HandCoins,
              key: WorkspaceSettingsTabs.Budget,
              label: tSubscription('tab.budget'),
            },
            canViewBilling && {
              icon: CreditCard,
              key: WorkspaceSettingsTabs.Billing,
              label: tSubscription('tab.billing'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.Subscription,
          scope: 'space',
          title: t('group.subscription'),
        },
        {
          items: [
            // AI provider config (keys/endpoints) is shared workspace infra —
            // Admin-or-higher, hidden from members entirely.
            canManageWorkspace && {
              icon: Brain,
              key: WorkspaceSettingsTabs.Provider,
              label: t('tab.provider'),
            },
            // Service-model preferences steer the shared workspace model
            // policy — Admin-or-higher, hidden from members like Provider.
            canManageWorkspace && {
              icon: Sparkles,
              key: WorkspaceSettingsTabs.ServiceModel,
              label: t('tab.serviceModel'),
            },
            // Shortcut into Plugins > Installed Skills for users used to finding it in Settings.
            {
              external: true,
              href: slug
                ? `/${slug}${MARKETPLACE_INSTALLED_SKILLS_PATH}`
                : MARKETPLACE_INSTALLED_SKILLS_PATH,
              icon: SkillsIcon,
              key: WorkspaceSettingsTabs.Skill,
              label: t('workspaceSetting.tab.skill'),
            },
            // Label registry is readable by everyone; the page itself keeps
            // management actions behind the admin gate (disabled, not hidden).
            {
              icon: TagIcon,
              key: WorkspaceSettingsTabs.Labels,
              label: t('workspaceSetting.tab.labels'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.Agent,
          scope: 'space',
          title: t('workspaceSetting.group.agent'),
        },
        // The member's own memory, right under the Agent group as in personal
        // settings. Its pages are personal in every space, so each links to
        // `/settings/memory/*`; it sits in the space set to stay next to Agent.
        {
          items: [
            {
              href: `/settings/${SettingsTabs.Memory}`,
              icon: BrainCircuit,
              key: SettingsTabs.Memory,
              label: t('tab.memory'),
            },
          ],
          key: WorkspaceSettingsGroupKey.Memory,
          scope: 'space',
          title: t('tab.memory'),
        },
        // What the workspace's agents run on and spend: machines, coding-agent
        // subscriptions, code environments and the drive. Each item keeps its
        // own gate; the group only puts the shared capacity in one place.
        {
          items: [
            {
              icon: MonitorSmartphoneIcon,
              key: WorkspaceSettingsTabs.Devices,
              label: t('tab.devices'),
            },
            // The coding-agent accounts are shared capacity every agent routes
            // onto, so taking one in or out of rotation is an admin decision.
            canManageWorkspace && {
              icon: GaugeIcon,
              key: WorkspaceSettingsTabs.SubscriptionAccounts,
              label: t('tab.subscriptionAccounts'),
            },
            // Environments & Vault, always there: what a run starts from and
            // the secrets it reads, in one place. An environment is a definition,
            // written down before anything runs it, so it needs no drive.
            {
              icon: ContainerIcon,
              key: WorkspaceSettingsTabs.Environments,
              label: t('tab.environmentsAndCreds'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.Resource,
          scope: 'space',
          title: t('group.resource'),
        },
        {
          items: [
            // Shortcut into Plugins > Installed MCP servers for users used to finding it in Settings.
            {
              external: true,
              href: slug
                ? `/${slug}${MARKETPLACE_INSTALLED_MCP_PATH}`
                : MARKETPLACE_INSTALLED_MCP_PATH,
              icon: Cable,
              key: WorkspaceSettingsTabs.Mcp,
              label: tDiscover('tab.mcp'),
            },
            // Every member sees the workspace's event subscriptions, so it is
            // clear what fires the shared agents; managing one is per row.
            enableWebhook && {
              icon: ZapIcon,
              key: WorkspaceSettingsTabs.Automations,
              label: t('tab.automations'),
            },
            // The workspace's agents' webhooks; made on each agent's page, managed here too.
            enableWebhook && {
              icon: WebhookIcon,
              key: WorkspaceSettingsTabs.Webhooks,
              label: t('tab.webhooks'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.Connection,
          scope: 'space',
          title: t('group.connection'),
        },
        // The Admin group is available to Admin and Owner.
        canManageWorkspace && {
          items: [
            {
              icon: Database,
              key: WorkspaceSettingsTabs.Storage,
              label: t('tab.storage'),
            },
            {
              icon: ScrollText,
              key: WorkspaceSettingsTabs.AuditLog,
              label: t('workspaceSetting.tab.auditLog'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.Admin,
          scope: 'space',
          title: t('workspaceSetting.group.admin'),
        },
        // What the workspace stores and the keys that act on it. Trash is
        // visible to every role — the server shows owners the whole bin and
        // members only what they deleted. API Key keeps its member-level gate.
        {
          items: [
            {
              icon: Trash2,
              key: WorkspaceSettingsTabs.Trash,
              label: t('tab.trash'),
            },
            canCreateContent && {
              icon: KeyIcon,
              key: WorkspaceSettingsTabs.APIKey,
              label: tAuth('tab.apikey'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.Data,
          scope: 'space',
          title: t('group.data'),
        },
        // App preferences of the account set — low-frequency, so the sidebar
        // starts it collapsed. Diagnostics (desktop only) and Labs are user preferences; OAuth
        // apps keep their Labs gate.
        {
          items: [
            isDesktop && {
              href: `/settings/${SettingsTabs.Proxy}`,
              icon: EthernetPort,
              key: SettingsTabs.Proxy,
              label: t('tab.proxy'),
            },
            isDesktop && {
              href: `/settings/${SettingsTabs.SystemTools}`,
              icon: TerminalSquare,
              key: SettingsTabs.SystemTools,
              label: t('tab.systemTools'),
            },
            isDesktop && {
              icon: Stethoscope,
              key: WorkspaceSettingsTabs.Advanced,
              label: t('tab.diagnostics'),
            },
            enableOAuthApps && {
              icon: AppWindowIcon,
              key: WorkspaceSettingsTabs.OAuthApps,
              label: tAuth('tab.oauthApps'),
            },
            {
              icon: FlaskConical,
              key: WorkspaceSettingsTabs.Labs,
              label: tLabs('title'),
            },
            !hideDocs && {
              icon: Info,
              key: WorkspaceSettingsTabs.About,
              label: t('tab.about'),
            },
          ].filter(Boolean) as WorkspaceSettingCategoryItem[],
          key: WorkspaceSettingsGroupKey.System,
          scope: 'account',
          title: t('group.systemDeveloper'),
        },
      ].filter(Boolean) as WorkspaceSettingCategoryGroup[],
    [
      t,
      tAuth,
      tDiscover,
      tLabs,
      tSubscription,
      slug,
      enableOAuthApps,
      canManageWorkspace,
      canViewBilling,
      canCreateContent,
      hideDocs,
      enableWebhook,
      enableBusinessFeatures,
      codingPlansTab,
      avatarUrl,
      username,
    ],
  );
};
