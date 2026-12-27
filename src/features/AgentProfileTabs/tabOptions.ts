import type { LucideIcon } from 'lucide-react';
import urlJoin from 'url-join';

import {
  type BusinessAgentProfileTab,
  businessAgentProfileTabs,
} from '@/business/client/agentProfileTabs';
import type { BusinessAgentProfileTabItem } from '@/business/client/hooks/useBusinessAgentProfileTabs';

export type BuiltinAgentProfileTab =
  | 'automations'
  | 'channel'
  | 'character'
  | 'credentials'
  | 'deliveries'
  | 'engine'
  | 'environment'
  | 'graph'
  | 'inbox'
  | 'instruction'
  | 'knowledge'
  | 'mail'
  | 'opening'
  | 'permission'
  | 'profile'
  | 'self-evolving'
  | 'share'
  | 'skills'
  | 'statistics'
  | 'tools'
  | 'webhook';

export type AgentProfileTab = BuiltinAgentProfileTab | BusinessAgentProfileTab;

export interface AgentProfileTabOption {
  /** An added page: the built-in one it follows, whose section it joins. */
  after?: BuiltinAgentProfileTab;
  /** Only added pages bring their own; the sidebar knows the built-in ones. */
  icon?: LucideIcon;
  label: string;
  /** For an entry that leads out of the profile group; it replaces opening the page beside the rest. */
  onOpen?: () => void;
  value: AgentProfileTab;
}

export type AgentProfileTabGroupKey =
  'advanced' | 'connections' | 'general' | 'growth' | 'profile' | 'setup' | 'shape';

export interface AgentProfileTabGroup {
  key: AgentProfileTabGroupKey;
  options: AgentProfileTabOption[];
}

export const buildAgentProfileTabPath = (agentId: string, tab: AgentProfileTab) =>
  urlJoin('/agent', agentId, tab);

const PROFILE_SEGMENTS = [
  'profile|character|instruction|knowledge(?:/documents)?|engine|environment|tools|skills|credentials|opening|graph|inbox',
  'mail(?:/[^/]+)?|channel(?:/[^/]+)?|automations|webhook|self-evolving(?:/[^/]+)*',
  'deliveries|statistics|permission|share',
  ...businessAgentProfileTabs,
].join('|');

const AGENT_PROFILE_ROUTE = new RegExp(`^(?:/[^/]+)?/agent/[^/]+/(${PROFILE_SEGMENTS})/?$`);

/**
 * The profile-group tab a URL belongs to, if any. Anchored on Agent subroutes,
 * not substrings: `/channels/:id` and workspace slugs such as `channel-team`
 * are not part of the group.
 */
export const getAgentProfileTab = (pathname: string): AgentProfileTab | undefined => {
  const segment = AGENT_PROFILE_ROUTE.exec(
    pathname.replace(/^\/_dangerous_local_dev_proxy(?=\/)/, ''),
  )?.[1];

  return segment?.split('/')[0] as AgentProfileTab | undefined;
};

/**
 * Which segments the profile-group switcher shows.
 *
 * `canConfigure` is the same gate `ResourceConfigAccessGate` applies to the
 * Profile / Channels routes: without edit-level access those pages bounce the
 * member straight back out with a toast, so the segment must not offer the
 * click. Statistics carries no such gate and is always listed.
 *
 * The tab owned by the current page is always kept, even when the gates would
 * drop it — otherwise `value` would point at no option and the switcher would
 * render with nothing selected on the very page that owns it.
 */
export const buildAgentProfileTabOptions = ({
  active,
  automationsSupported = false,
  canConfigure,
  characterSupported = false,
  deliveriesSupported = false,
  graphSupported = false,
  hosted = false,
  instructionSupported,
  labels,
  mailSupported,
  openingSupported = false,
  permissionSupported = false,
  selfLearningSupported,
  shareSupported,
  heterogeneous,
  webhookSupported = false,
}: {
  active: AgentProfileTab;
  /** Inbound webhooks are switched on for this member (`webhook`). */
  automationsSupported?: boolean;
  canConfigure: boolean;
  /** This surface lists the character card; mobile has its own settings screen. */
  characterSupported?: boolean;
  /** This deployment records the agent's deliveries and this surface lists them (`deliveries`). */
  deliveriesSupported?: boolean;
  /** The Graph runtime option applies to this agent on this surface (`graph`). */
  graphSupported?: boolean;
  /**
   * A hosted External Agent: it runs on its own platform and takes its runs from its inbox
   * (`heterogeneousProvider.delivery: 'inbox'`). It has an inbox and nowhere of ours to run.
   */
  hosted?: boolean;
  /**
   * The agent's core instruction reaches the model (`instruction`): every LobeHub agent, and a
   * heterogeneous one that appends it to its own system prompt. Defaults to `!heterogeneous`.
   */
  instructionSupported?: boolean;
  labels: Record<BuiltinAgentProfileTab, string>;
  mailSupported: boolean;
  /** This surface lists the opening page; mobile has its own settings screen. */
  openingSupported?: boolean;
  /** The agent lives in a workspace and this surface lists the page (`permission`). */
  permissionSupported?: boolean;
  selfLearningSupported: boolean;
  shareSupported: boolean;
  /**
   * Heterogeneous agents (Claude Code, Codex, …) bring their own tools and skills, so the tools,
   * skills and knowledge pages have nothing to configure for them.
   */
  heterogeneous: boolean;
  /** Generic webhooks are switched on for this member (`webhook`). */
  webhookSupported?: boolean;
}): AgentProfileTabOption[] => {
  const showProfile = canConfigure || active === 'profile';
  const showCharacter = (canConfigure && characterSupported) || active === 'character';
  // Pages that edit the agent configuration share the Profile access gate.
  const showEngine = canConfigure || active === 'engine';
  const showKnowledge = (canConfigure && !heterogeneous) || active === 'knowledge';
  const showInstruction =
    (canConfigure && (instructionSupported ?? !heterogeneous)) || active === 'instruction';
  // Where the agent runs and what it needs there. A LobeHub agent's tools reach a device just as a
  // heterogeneous agent's CLI does, so nearly every agent has the page. A hosted agent runs on its
  // own platform: there is nothing of ours to pick or configure, so it has none.
  const showEnvironment = (canConfigure && !hosted) || active === 'environment';
  // Where a hosted agent's runs wait for it, and the keys it takes them with.
  const showInbox = (canConfigure && hosted) || active === 'inbox';
  const showTools = (canConfigure && !heterogeneous) || active === 'tools';
  const showSkills = (canConfigure && !heterogeneous) || active === 'skills';
  const showCredentials = (canConfigure && !heterogeneous) || active === 'credentials';
  const showOpening = (canConfigure && openingSupported) || active === 'opening';
  const showGraph = (canConfigure && graphSupported) || active === 'graph';
  // A hosted agent already lives on its own platform, with its own presence there: LobeHub reaches
  // it through its inbox alone, so it gets no LobeHub mail address and no IM bots.
  const showMail = (canConfigure && mailSupported && !hosted) || active === 'mail';
  // Channels can dispatch to a bound device; cloud sandbox support is not required.
  const showChannel = (canConfigure && !hosted) || active === 'channel';
  // What wakes this agent without the user, as in Settings → Automations: every member who can
  // see the agent may look, and each row says whether they may check or delete it.
  const showAutomations = automationsSupported || active === 'automations';
  // Creating a webhook lets outsiders wake the agent, so it needs the same edit access.
  const showWebhook = (canConfigure && webhookSupported) || active === 'webhook';
  // Sharing hands visitors real execution on the owner's account, so the
  // segment follows the same configure gate as Profile / Channels on top of the
  // capability gate (personal, non-builtin agents on deployments that allow it).
  const showShare = (canConfigure && shareSupported) || active === 'share';
  const showSelfLearning = selfLearningSupported || active === 'self-evolving';
  // Like Statistics, a read-only record: every member who can see the agent may look.
  const showDeliveries = deliveriesSupported || active === 'deliveries';
  // Statistics counts the tokens LobeHub spends running the agent. A hosted agent runs on its own
  // platform and spends none here, so the page would only ever be empty.
  const showStatistics = !hosted || active === 'statistics';
  // The page applies the same edit gate and bounces anyone else back with a toast.
  const showPermission = (canConfigure && permissionSupported) || active === 'permission';

  return [
    showProfile ? { label: labels.profile, value: 'profile' as const } : null,
    showCharacter ? { label: labels.character, value: 'character' as const } : null,
    showInstruction ? { label: labels.instruction, value: 'instruction' as const } : null,
    showKnowledge ? { label: labels.knowledge, value: 'knowledge' as const } : null,
    showOpening ? { label: labels.opening, value: 'opening' as const } : null,
    showEngine ? { label: labels.engine, value: 'engine' as const } : null,
    showEnvironment ? { label: labels.environment, value: 'environment' as const } : null,
    showTools ? { label: labels.tools, value: 'tools' as const } : null,
    showSkills ? { label: labels.skills, value: 'skills' as const } : null,
    showCredentials ? { label: labels.credentials, value: 'credentials' as const } : null,
    showInbox ? { label: labels.inbox, value: 'inbox' as const } : null,
    showMail ? { label: labels.mail, value: 'mail' as const } : null,
    showChannel ? { label: labels.channel, value: 'channel' as const } : null,
    showAutomations ? { label: labels.automations, value: 'automations' as const } : null,
    showWebhook ? { label: labels.webhook, value: 'webhook' as const } : null,
    showGraph ? { label: labels.graph, value: 'graph' as const } : null,
    showSelfLearning ? { label: labels['self-evolving'], value: 'self-evolving' as const } : null,
    showDeliveries ? { label: labels.deliveries, value: 'deliveries' as const } : null,
    showStatistics ? { label: labels.statistics, value: 'statistics' as const } : null,
    showPermission ? { label: labels.permission, value: 'permission' as const } : null,
    showShare ? { label: labels.share, value: 'share' as const } : null,
  ].filter((option) => !!option);
};

/**
 * Lists each added page right after the built-in one it names, or last when that one is hidden. One
 * named like a built-in page takes that page's place.
 */
export const addBusinessAgentProfileTabs = (
  options: AgentProfileTabOption[],
  added: BusinessAgentProfileTabItem[],
): AgentProfileTabOption[] =>
  added.reduce<AgentProfileTabOption[]>((list, tab) => {
    if (list.some(({ value }) => value === tab.value))
      return list.map((option) => (option.value === tab.value ? tab : option));
    const position = list.findIndex(({ value }) => value === tab.after);
    if (position < 0) return [...list, tab];
    return [...list.slice(0, position + 1), tab, ...list.slice(position + 1)];
  }, options);

const AGENT_PROFILE_TAB_GROUPS: {
  key: AgentProfileTabGroupKey;
  tabs: BuiltinAgentProfileTab[];
}[] = [
  { key: 'profile', tabs: ['profile'] },
  { key: 'shape', tabs: ['character', 'instruction', 'knowledge', 'opening'] },
  { key: 'setup', tabs: ['engine', 'environment', 'tools', 'skills', 'credentials'] },
  { key: 'connections', tabs: ['inbox', 'mail', 'channel'] },
  { key: 'advanced', tabs: ['automations', 'webhook', 'graph'] },
  { key: 'growth', tabs: ['self-evolving', 'deliveries', 'statistics'] },
  { key: 'general', tabs: ['permission', 'share'] },
];

/**
 * Sidebar sections for the visible tabs; a section with nothing to open is left out.
 *
 * `flat` lists every tab in one untitled section, for an agent with too few pages for headings to
 * help (a hosted agent: profile, character card, opening, engine and its inbox).
 */
export const groupAgentProfileTabOptions = (
  options: AgentProfileTabOption[],
  { flat = false }: { flat?: boolean } = {},
): AgentProfileTabGroup[] => {
  if (flat) return options.length > 0 ? [{ key: 'general', options }] : [];

  return AGENT_PROFILE_TAB_GROUPS.map(({ key, tabs }) => ({
    key,
    options: tabs.flatMap((tab) =>
      options.filter((option) => (option.after ? option.after === tab : option.value === tab)),
    ),
  })).filter((group) => group.options.length > 0);
};
