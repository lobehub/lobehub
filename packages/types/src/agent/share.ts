import type { ShareVisibility } from '../topic';
import type { CollectionWorkVersionMetadata, WorkItem } from '../work';
import { normalizeBuiltinToolIdentifier } from './pluginConfig';

/**
 * An Agent share's reach. `private` pauses it for everyone but the owner. `card` admits only the
 * people the owner granted it to by sharing the Agent's card into a Channel; its link page stays
 * closed. `link` opens it to anyone signed in with the link, card grantees included.
 */
export type AgentShareVisibility = ShareVisibility | 'card';

/** Who funds visitor runs of a shared Agent: its owning account/workspace (`owner`) or the visitor (`visitor`). */
export const AGENT_SHARE_BILLING_MODES = ['owner', 'visitor'] as const;
export type AgentShareBillingMode = (typeof AGENT_SHARE_BILLING_MODES)[number];

/**
 * Whether the share's creator (and, in a Workspace, the Agent's editors) may read visitor
 * conversations. On by default while the owner pays for them; the creator can turn it off. A
 * conversation its visitor pays for is the visitor's own, so no stored choice opens it.
 */
export const canCreatorViewShareSessions = (
  config:
    { allowCreatorViewSessions?: boolean; billingMode?: AgentShareBillingMode } | null | undefined,
): boolean => config?.billingMode !== 'visitor' && (config?.allowCreatorViewSessions ?? true);

/** A share that admits someone besides its owner: by link, or by an owner's card. */
export const isLiveAgentShareVisibility = (visibility: string | null | undefined) =>
  visibility === 'link' || visibility === 'card';

/**
 * Where an Agent share grant came from: the owner's card message the grantee added it from, or
 * the owner approving the grantee's request to use the Agent (`channel_agent_grants` row).
 * `allChannels` marks an approval the owner gave for every Channel: the grantee may then use the
 * Agent in any group they share with it without asking again, until the owner revokes it. `card`
 * keeps the card grant a request took over, so revoking the request gives it back. `direct` is
 * the owner granting the person by hand from the share settings (`grantedBy` is the userId who
 * granted it).
 */
export type AgentShareCardGrantSource = { channelId: string; messageId: string; type: 'card' };
export type AgentShareGrantSource =
  | AgentShareCardGrantSource
  | {
      allChannels?: true;
      card?: AgentShareCardGrantSource;
      channelId: string;
      grantId: string;
      type: 'request';
    }
  | { grantedBy: string; type: 'direct' };

/** A person the owner granted the share to (by card, request or directly), for the owner's share settings. */
export interface AgentShareGrantItem {
  createdAt: Date;
  source: AgentShareGrantSource;
  user: {
    avatar: string | null;
    fullName: string | null;
    id: string;
    username: string | null;
  };
}

/** A creator-authored visitor task, independent of the agent's opening questions. */
export interface AgentShareDemoCase {
  description: string;
  /** Displayed as the example task and carried into the visitor's conversation draft. */
  prompt: string;
}

/** Explicit public projection: no conversation, message, owner, or tool provenance. */
export type SharedAgentWork = Pick<
  WorkItem,
  | 'createdAt'
  | 'description'
  | 'id'
  | 'identifier'
  | 'resourceType'
  | 'status'
  | 'title'
  | 'type'
  | 'updatedAt'
  | 'url'
> & {
  /** A collection Work's images, so its card shows the count and opens the grid; `url` is the cover. */
  collection?: CollectionWorkVersionMetadata;
  totalCost: number | null;
};

/** Creator-side delivery aggregates; selection for the showcase does not change the sample. */
export interface SharedAgentDeliveryStats {
  /** Mean elapsed seconds across finished operations with valid timestamps. */
  averageOperationDurationSeconds: number | null;
  /** Mean measured Work cost; cumulative versions from one operation are not added twice. */
  averageWorkCost: number | null;
  lastDeliveredAt: Date | null;
  workCount: number;
}

/**
 * The share's own rules, restated for the visitor BEFORE they invest in a
 * conversation. Every value here already governs the runtime; the profile
 * surface exists so the visitor learns them up front instead of by hitting
 * an error mid-chat.
 */
export interface SharedAgentTerms {
  /** Whether the creator, and a Workspace Agent's editors, may read visitor conversations. */
  allowCreatorViewSessions: boolean;
  /**
   * Total upload space (bytes) the creator opened to visitor attachments on
   * this share; `0` means attachments are off and the composer hides them.
   */
  maxFileStorage: number;
  /** Messages this visitor may send to the share in total. */
  maxMessagesPerVisitor: number;
}

/**
 * Aggregate reach of the share. `views` is a raw page-view counter (not
 * deduplicated); `visitors` and `conversations` come from the share's topics.
 */
export interface SharedAgentStats extends SharedAgentDeliveryStats {
  conversations: number;
  views: number;
  visitors: number;
}

/** Agent metadata exposed to visitors of an agent share, including signed-out ones. */
export interface SharedAgentUploadAbility {
  audio: boolean;
  image: boolean;
  video: boolean;
}

export interface SharedAgentData {
  agentId: string;
  agentMeta: {
    avatar: string | null;
    backgroundColor: string | null;
    description: string | null;
    name: string | null;
    /**
     * Creator-authored starter prompts. The owner-facing surface has always
     * had these; the visitor profile is the first place they reach the person
     * who actually needs the hint.
     */
    openingQuestions: string[];
    /** Free-form labels from `agents.tags`. */
    tags: string[];
    title: string | null;
  };
  /** The creator's billing scope, without exposing the owning Workspace id. */
  billingScope: 'personal' | 'workspace';
  /**
   * Who published this share. In a market of user-made agents the creator is
   * the quality signal a visitor has before any usage number exists.
   */
  creator: {
    avatar: string | null;
    name: string | null;
  };
  demoCases: AgentShareDemoCase[];
  featuredWorks: SharedAgentWork[];
  /**
   * True when the requesting user (`ctx.userId`) is the creator of the
   * shared agent — lets the client render owner-only affordances (e.g. an
   * "edit share" link) instead of the plain visitor UI.
   */
  isOwner: boolean;
  /**
   * Slug of the Workspace that owns a Workspace share, returned only to its
   * owner so the "settings" link can open the share inside that Workspace
   * rather than the active one. Always `null` for visitors and personal shares.
   */
  ownerWorkspaceSlug: string | null;
  shareId: string;
  /** The share's custom URL slug, if the creator has set one. `null` otherwise. */
  slug: string | null;
  stats: SharedAgentStats;
  terms: SharedAgentTerms;
  /**
   * Identifiers of the tools the creator opened to visitors. Identifiers only
   * — never the granted API list, which is owner-facing configuration.
   */
  toolGrants: string[];
  /**
   * Which media the visitor composer may attach, derived server-side from
   * the agent's model abilities so the model itself, which is
   * owner-facing, stays hidden. Documents are always allowed; these only gate
   * direct media input.
   */
  uploadAbility: SharedAgentUploadAbility;
  visibility: AgentShareVisibility;
  /** The share whose usage notice must be shown before the visitor sends a request. */
  visitorPaysShareId?: string;
}

/**
 * One tool the creator granted to share visitors.
 *
 * Lives in `@lobechat/types` (rather than next to the other agent-share
 * helpers in `@lobechat/const`) because both `@lobechat/const` and
 * `@lobechat/types`' own `AgentShareVisitorContext` need it, and `const`
 * already depends on `types` — the reverse direction would be a cycle.
 */
export interface AgentShareToolGrant {
  /**
   * Granted API names. Omitted = every API the tool offers (still subject to
   * the runtime visitor gates). Never an empty array — a tool with no granted
   * API is simply absent from the list.
   */
  apis?: string[];
  identifier: string;
}

/**
 * Tool grants under each tool's current identifier. A grant saved before a
 * rename and one saved after it are the same grant, so they merge; without
 * that, revoking the tool would leave the legacy entry behind.
 */
export const normalizeShareToolGrants = (
  toolGrants: readonly AgentShareToolGrant[],
): AgentShareToolGrant[] => {
  const merged = new Map<string, AgentShareToolGrant>();
  for (const grant of toolGrants) {
    const identifier = normalizeBuiltinToolIdentifier(grant.identifier);
    const existing = merged.get(identifier);
    if (!existing) {
      merged.set(identifier, { ...grant, identifier });
      continue;
    }
    merged.set(
      identifier,
      existing.apis && grant.apis
        ? { apis: [...new Set([...existing.apis, ...grant.apis])], identifier }
        : { identifier },
    );
  }
  return [...merged.values()];
};
