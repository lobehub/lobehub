/**
 * Tab identifiers for the workspace-scoped settings surface
 * (`/:workspaceSlug/settings/*`).
 *
 * Intentionally separate from `SettingsTabs` (personal settings) — the two
 * surfaces evolve independently and must not share enum members.
 */
export enum WorkspaceSettingsTabs {
  About = 'about',
  Advanced = 'advanced',
  APIKey = 'apikey',
  Appearance = 'appearance',
  AuditLog = 'audit-log',
  Automations = 'automations',
  Billing = 'billing',
  Budget = 'budget',
  /** Optional business tab; listed only where `useCodingPlansTab` supplies it. */
  CodingPlans = 'coding-plans',
  Connector = 'connector',
  Conversation = 'conversation',
  Credits = 'credits',
  Creds = 'credential',
  Devices = 'devices',
  Environments = 'environments',
  General = 'general',
  Hotkey = 'hotkey',
  Labels = 'labels',
  Labs = 'labs',
  Members = 'members',
  Notification = 'notification',
  OAuthApps = 'oauth-apps',
  Plans = 'plans',
  Profile = 'profile',
  Provider = 'provider',
  ServiceModel = 'service-model',
  Skill = 'skill',
  Stats = 'statistics',
  Storage = 'storage',
  SubscriptionAccounts = 'subscription-accounts',
  Teams = 'teams',
  Trash = 'trash',
  Triggers = 'triggers',
  Usage = 'usage',
  Webhooks = 'webhooks',
}

export const DEFAULT_WORKSPACE_SETTINGS_TAB = WorkspaceSettingsTabs.General;
