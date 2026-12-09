import {
  AGENT_SHARE_DEFAULT_MAX_FILE_STORAGE,
  AGENT_SHARE_DEFAULT_MAX_MESSAGES_PER_VISITOR,
  AGENT_SHARE_DEFAULT_MONTHLY_SPEND_LIMIT,
  AGENT_SHARE_SLUG_PATTERN,
  RESERVED_AGENT_SHARE_SLUGS,
} from '@lobechat/const';
import type {
  AgentShareAuthorizationNotice,
  AgentShareAuthorizationObserver,
  AgentShareGrantItem,
  AgentShareGrantSource,
  AgentSharePersonGrantAuthorizationSnapshot,
  AgentShareVisibility,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, exists, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';

import type {
  AgentShareConfig,
  AgentShareConfigPatch,
  AgentShareItem,
  NormalizedAgentShareConfig,
} from '../../schemas';
import { agents, agentShareGrants, agentShares, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { agentShareAdmits } from '../../utils/agentShareAdmits';
import type { AgentShareAuthorizationState } from '../../utils/agentShareAuthorization';
import { diffAgentShareAuthorization } from '../../utils/agentShareAuthorization';
import { normalizeInboxAgentAvatar, normalizeInboxAgentTitle } from '../../utils/inboxAgent';
import { notTrashed } from '../../utils/softDelete';
import { isUuid } from '../../utils/uuid';
import { assertFeaturedWorks, type FeaturedWorksValidator } from './featuredWorks';
import { grantSourceAfterRevoke, takeOverGrantSource } from './requestGrantSource';

const DEFAULT_AGENT_SHARE_CONFIG = {
  allowCreatorViewSessions: false,
  allowReadMemory: false,
  demoCases: [],
  featuredWorkIds: [],
  maxFileStorage: AGENT_SHARE_DEFAULT_MAX_FILE_STORAGE,
  maxMessagesPerVisitor: AGENT_SHARE_DEFAULT_MAX_MESSAGES_PER_VISITOR,
  monthlySpendLimit: AGENT_SHARE_DEFAULT_MONTHLY_SPEND_LIMIT,
  tipsEnabled: true,
  toolGrants: [],
} satisfies AgentShareConfig;

/** Fill fields missing from rows created before a field was introduced, or never explicitly set. */
const normalizeAgentShareConfig = (
  config: AgentShareConfig | null,
): NormalizedAgentShareConfig => ({
  allowCreatorViewSessions:
    config?.allowCreatorViewSessions ?? DEFAULT_AGENT_SHARE_CONFIG.allowCreatorViewSessions,
  allowReadMemory: config?.allowReadMemory ?? DEFAULT_AGENT_SHARE_CONFIG.allowReadMemory,
  autoGrantAgentTools: config?.autoGrantAgentTools,
  /** Left absent like `skillGrants`: absent marks a share whose Agent tools were never reviewed. */
  declinedGrantIds: config?.declinedGrantIds,
  demoCases: config?.demoCases ?? [],
  deviceAccess: config?.deviceAccess ?? 'none',
  deviceAllowUserIds: config?.deviceAllowUserIds ?? [],
  featuredWorkIds: config?.featuredWorkIds ?? [],
  listedInMarket: config?.listedInMarket,
  maxFileStorage: config?.maxFileStorage ?? DEFAULT_AGENT_SHARE_CONFIG.maxFileStorage,
  maxMessagesPerVisitor:
    config?.maxMessagesPerVisitor ?? DEFAULT_AGENT_SHARE_CONFIG.maxMessagesPerVisitor,
  monthlySpendLimit: config?.monthlySpendLimit ?? DEFAULT_AGENT_SHARE_CONFIG.monthlySpendLimit,
  /**
   * Left absent rather than defaulted to `[]`: both read as "no skill
   * granted", so a default would only write a value the creator never picked.
   */
  skillGrants: config?.skillGrants,
  seedDefaultGrants: config?.seedDefaultGrants,
  slug: config?.slug,
  /** Left absent like `slug`: readers take absent as `playful`. */
  tipStyle: config?.tipStyle,
  tipsEnabled: config?.tipsEnabled ?? DEFAULT_AGENT_SHARE_CONFIG.tipsEnabled,
  toolGrants: config?.toolGrants ?? DEFAULT_AGENT_SHARE_CONFIG.toolGrants,
});

/** An `agentShares` row with `shareConfig` filled via `normalizeAgentShareConfig`. */
type NormalizedAgentShareItem = Omit<AgentShareItem, 'shareConfig'> & {
  shareConfig: NormalizedAgentShareConfig;
};

export type AgentShareData = NonNullable<
  Awaited<ReturnType<(typeof AgentShareModel)['findByShareId']>>
>;

/** Minimal locked-row snapshot returned by {@link AgentShareModel.lockScopedAgentRow}. */
interface LockedAgentSnapshot {
  id: string;
  /** The agent's own profile slug (`agents.slug`), unique per owner only. */
  slug: string | null;
  workspaceId: string | null;
}

interface AgentShareModelOptions {
  /** Re-check Workspace share authority after the Agent row lock is acquired. */
  authorizeMutation?: (tx: LobeChatDatabase, agentId: string) => Promise<void>;
  /** Told about every authorization change this model's mutations make. */
  onAuthorizationChange?: AgentShareAuthorizationObserver;
  /** See {@link FeaturedWorksValidator}. */
  validateFeaturedWorks?: FeaturedWorksValidator;
}

/**
 * Static share-slug rules shared by the owner-facing `updateSlug` and the
 * best-effort seed in `create`. A UUID-shaped slug would be unreachable:
 * `findBySlugOrId` resolves UUID-shaped input as a share id before ever trying
 * the slug lookup. Returns `null` when the slug passes.
 */
const getShareSlugRejection = (
  slug: string,
): 'INVALID_SHARE_SLUG' | 'RESERVED_SHARE_SLUG' | null => {
  if (!AGENT_SHARE_SLUG_PATTERN.test(slug) || isUuid(slug)) return 'INVALID_SHARE_SLUG';
  if (RESERVED_AGENT_SHARE_SLUGS.includes(slug)) return 'RESERVED_SHARE_SLUG';
  return null;
};

export type { FeaturedWorksValidator } from './featuredWorks';

export class AgentShareModel {
  private authorizeMutation?: AgentShareModelOptions['authorizeMutation'];
  private db: LobeChatDatabase;
  private onAuthorizationChange?: AgentShareAuthorizationObserver;
  private userId: string;
  private validateFeaturedWorks?: AgentShareModelOptions['validateFeaturedWorks'];
  private workspaceId?: string;

  constructor(
    db: LobeChatDatabase,
    userId: string,
    workspaceId?: string,
    options: AgentShareModelOptions = {},
  ) {
    this.authorizeMutation = options.authorizeMutation;
    this.db = db;
    this.onAuthorizationChange = options.onAuthorizationChange;
    this.userId = userId;
    this.validateFeaturedWorks = options.validateFeaturedWorks;
    this.workspaceId = workspaceId;
  }

  /**
   * Scope a share to the Agent's current tenancy. In personal mode the caller
   * must still own the Agent; Workspace authorization is enforced by the
   * resource-permission service before this model is called.
   */
  private scope = () =>
    exists(
      this.db
        .select({ id: agents.id })
        .from(agents)
        .where(
          this.workspaceId
            ? and(
                eq(agents.id, agentShares.agentId),
                eq(agents.workspaceId, this.workspaceId),
                notTrashed(agents.isDeleted),
              )
            : and(
                eq(agents.id, agentShares.agentId),
                eq(agents.userId, this.userId),
                isNull(agents.workspaceId),
                notTrashed(agents.isDeleted),
              ),
        ),
    );

  /**
   * Take `FOR UPDATE` on the owned Agent row from an ALREADY-OPEN
   * transaction, without opening one of its own. Every instance mutation
   * below (`create`, `updateConfig`, `updateVisibility`, `deleteByAgentId`,
   * `updateSlug`) serializes on this same physical row, so two concurrent
   * writes on the same agent's share can never interleave.
   *
   * Returns `null` (never locks) when the agent does not exist in the requested
   * scope. Personal scope additionally requires ownership. Workspace callers
   * are checked once by the router and again through `authorizeMutation` after
   * this lock, closing the owner-handover race between authorization and write.
   */
  static lockScopedAgentRow = async (
    tx: LobeChatDatabase,
    agentId: string,
    params: { userId: string; workspaceId?: string },
  ): Promise<LockedAgentSnapshot | null> => {
    const [agent] = await tx
      .select({ id: agents.id, slug: agents.slug, workspaceId: agents.workspaceId })
      .from(agents)
      .where(
        params.workspaceId
          ? and(
              eq(agents.id, agentId),
              eq(agents.workspaceId, params.workspaceId),
              notTrashed(agents.isDeleted),
            )
          : and(
              eq(agents.id, agentId),
              eq(agents.userId, params.userId),
              isNull(agents.workspaceId),
              notTrashed(agents.isDeleted),
            ),
      )
      .for('update');

    return agent ?? null;
  };

  /**
   * Cross-agent slug uniqueness barrier, to be called from an already-open
   * transaction. `shareConfig.slug` has no unique index (see the schema
   * JSDoc), and the `agents.id FOR UPDATE` lock only serializes writes on the
   * SAME agent: two agents racing for one slug hold different row locks and
   * would both pass a plain conflict SELECT (neither sees the other's
   * uncommitted write). The check is therefore additionally serialized on a
   * transaction-scoped advisory lock keyed by the slug itself, released
   * automatically at commit/rollback.
   */
  private static isShareSlugTaken = async (
    tx: LobeChatDatabase,
    slug: string,
    agentId: string,
  ): Promise<boolean> => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`agent_share_slug:${slug}`}))`);

    const [conflict] = await tx
      .select({ id: agentShares.id })
      .from(agentShares)
      .where(
        and(sql`${agentShares.shareConfig} ->> 'slug' = ${slug}`, ne(agentShares.agentId, agentId)),
      )
      .limit(1);

    return !!conflict;
  };

  /**
   * Best-effort default for a brand-new share: the visitor url starts out as
   * `/a/<the agent's own profile slug>` instead of a bare UUID. Agent
   * slugs are unique per OWNER while share slugs are global, so a slug another
   * share already holds — or one the share rules reject — simply leaves the
   * seed unset; the owner can still pick any slug in the settings. Never
   * throws: a seed failure must not fail the share creation itself.
   */
  private static seedSlugFromAgent = async (
    tx: LobeChatDatabase,
    share: AgentShareItem,
    agentSlug: string | null,
  ): Promise<AgentShareItem> => {
    const slug = agentSlug?.trim().toLowerCase();
    if (!slug || getShareSlugRejection(slug)) return share;
    if (await AgentShareModel.isShareSlugTaken(tx, slug, share.agentId)) return share;

    const [updated] = await tx
      .update(agentShares)
      .set({
        shareConfig: sql<AgentShareConfig>`COALESCE(${agentShares.shareConfig}, '{}'::jsonb) || ${JSON.stringify({ slug })}::jsonb`,
      })
      .where(eq(agentShares.id, share.id))
      .returning();

    return updated ?? share;
  };

  /** The share fields authorization snapshots are drawn from, read under the caller's Agent row lock. */
  private static readAuthorizationState = async (
    tx: LobeChatDatabase,
    agentId: string,
  ): Promise<AgentShareAuthorizationState | null> => {
    const [share] = await tx
      .select({
        id: agentShares.id,
        shareConfig: agentShares.shareConfig,
        visibility: agentShares.visibility,
      })
      .from(agentShares)
      .where(eq(agentShares.agentId, agentId))
      .limit(1);
    return share ?? null;
  };

  /**
   * Run `mutation` and tell `observer` the authorization it changed, inside the caller's
   * transaction, so a rejecting observer rolls the mutation back. Without an observer the share is
   * not read twice.
   */
  private static observeShareMutation = async <T>(
    tx: LobeChatDatabase,
    observer: AgentShareAuthorizationObserver | undefined,
    params: {
      actorUserId: string;
      agentId: string;
      notice?: AgentShareAuthorizationNotice;
      workspaceId: string | null;
    },
    mutation: () => Promise<T>,
  ): Promise<T> => {
    if (!observer) return mutation();

    const before = await AgentShareModel.readAuthorizationState(tx, params.agentId);
    const result = await mutation();
    const after = await AgentShareModel.readAuthorizationState(tx, params.agentId);
    const changes = diffAgentShareAuthorization(before, after);
    if (changes.length > 0) await observer({ ...params, changes });
    return result;
  };

  /**
   * Run a share mutation under the Agent row lock and report the authorization it changed.
   * `notice` is what the actor confirmed for this one mutation.
   */
  private withScopedAgentLock = async <T>(
    agentId: string,
    mutation: (tx: LobeChatDatabase, agent: LockedAgentSnapshot) => Promise<T>,
    notice?: AgentShareAuthorizationNotice,
  ): Promise<T | null> =>
    this.db.transaction(async (transaction) => {
      const tx = transaction as LobeChatDatabase;
      const agent = await AgentShareModel.lockScopedAgentRow(tx, agentId, {
        userId: this.userId,
        workspaceId: this.workspaceId,
      });

      if (!agent) return null;
      await this.authorizeMutation?.(tx, agentId);

      return AgentShareModel.observeShareMutation(
        tx,
        this.onAuthorizationChange,
        { actorUserId: this.userId, agentId, notice, workspaceId: agent.workspaceId },
        () => mutation(tx, agent),
      );
    });

  /** Create a private share by default, or return the existing share for the agent. */
  create = async (agentId: string, visibility: AgentShareVisibility = 'private') => {
    const share = await this.withScopedAgentLock(agentId, async (tx, agent) => {
      // One row per agent, forever: `onConflictDoNothing` on `agentId` makes a
      // re-enable fall back to the SELECT below, returning the existing row
      // untouched. That is what keeps a share's id and custom slug — i.e. the
      // link already handed out — stable across a disable → re-enable cycle,
      // since disabling only flips `visibility` to `private`.
      const [created] = await tx
        .insert(agentShares)
        .values({
          agentId,
          // Only an inserted row carries the marker; the conflict path below
          // returns an existing share untouched.
          shareConfig: { ...DEFAULT_AGENT_SHARE_CONFIG, seedDefaultGrants: true },
          visibility,
        })
        .onConflictDoNothing({ target: agentShares.agentId })
        .returning();

      // Only a freshly minted row gets the profile-slug default; an existing
      // row keeps whatever slug (or none) its owner already chose.
      if (created) return AgentShareModel.seedSlugFromAgent(tx, created, agent.slug);

      const [existing] = await tx
        .select()
        .from(agentShares)
        .where(eq(agentShares.agentId, agentId))
        .limit(1);
      return existing ?? null;
    });

    if (!share) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Agent sharing is not available in this scope',
      });
    }

    return { ...share, shareConfig: normalizeAgentShareConfig(share.shareConfig) };
  };

  /** Get a share by agent ID for its owner. */
  getByAgentId = async (agentId: string): Promise<NormalizedAgentShareItem | null> => {
    const [share] = await this.db
      .select()
      .from(agentShares)
      .where(and(eq(agentShares.agentId, agentId), this.scope()))
      .limit(1);

    if (!share) return null;

    return { ...share, shareConfig: normalizeAgentShareConfig(share.shareConfig) };
  };

  /**
   * Minimal Workspace-wide share inventory for administrators. Deliberately
   * excludes `shareConfig` and Agent profile fields: an administrator may
   * audit and stop external exposure without gaining read access to a private
   * Agent's instructions, tools, credentials, or visitor conversations.
   */
  static listWorkspaceSharesForAudit = async (
    db: LobeChatDatabase,
    workspaceId: string,
    options: { limit: number; offset: number },
  ) =>
    db
      .select({
        agentId: agentShares.agentId,
        agentVisibility: agents.visibility,
        createdAt: agentShares.createdAt,
        ownerId: agents.userId,
        shareId: agentShares.id,
        shareVisibility: agentShares.visibility,
        updatedAt: agentShares.updatedAt,
        userViewCount: agentShares.userViewCount,
      })
      .from(agentShares)
      .innerJoin(agents, eq(agentShares.agentId, agents.id))
      .where(eq(agents.workspaceId, workspaceId))
      .orderBy(sql`${agentShares.updatedAt} DESC, ${agentShares.id} DESC`)
      .limit(options.limit)
      .offset(options.offset);

  /**
   * Administrative emergency stop for one Workspace share. This is a pause,
   * not an irreversible revoke: it keeps the row and URL so the Agent owner
   * may inspect the state and explicitly republish later.
   */
  static forceDisableWorkspaceShare = async (
    db: LobeChatDatabase,
    workspaceId: string,
    shareId: string,
    options: AgentShareModelOptions & {
      /** The administrator stopping the share, reported as the change's actor. */
      actorUserId: string;
    },
  ) =>
    db.transaction(async (transaction) => {
      const tx = transaction as LobeChatDatabase;
      const [share] = await tx
        .select({ agentId: agentShares.agentId })
        .from(agentShares)
        .innerJoin(agents, eq(agentShares.agentId, agents.id))
        .where(and(eq(agentShares.id, shareId), eq(agents.workspaceId, workspaceId)))
        .limit(1);
      if (!share) return null;

      // Serialize against owner-side enable/disable/config mutations, all of
      // which lock this same Agent row before touching the share.
      const agent = await AgentShareModel.lockScopedAgentRow(tx, share.agentId, {
        userId: '',
        workspaceId,
      });
      if (!agent) return null;
      // The administrator may lose membership or `agent:update:all` while waiting for this lock.
      // Recheck inside the transaction so a revocation that won the race also wins the mutation.
      await options.authorizeMutation?.(tx, share.agentId);

      const [updated] = await AgentShareModel.observeShareMutation(
        tx,
        options.onAuthorizationChange,
        { actorUserId: options.actorUserId, agentId: agent.id, workspaceId },
        () =>
          tx
            .update(agentShares)
            .set({ updatedAt: new Date(), visibility: 'private' })
            .where(and(eq(agentShares.id, shareId), eq(agentShares.agentId, agent.id)))
            .returning({
              agentId: agentShares.agentId,
              shareId: agentShares.id,
              visibility: agentShares.visibility,
            }),
      );
      return updated ?? null;
    });

  /**
   * Atomically merge client-owned fields into the existing config, preserving
   * sibling keys that were not part of this patch. A flat top-level jsonb
   * merge is enough here — unlike the old branch's `filePermissionConfig`,
   * every field on the current `AgentShareConfig` is a top-level scalar/array,
   * so there is no nested object that needs its own merge branch.
   *
   * `slug` is stripped even if smuggled past the type — it has its own
   * validated write path (`updateSlug`).
   *
   * `options.notice` is the notice the actor confirmed for this patch (e.g. widening device
   * access), reported with the authorization changes it makes.
   */
  updateConfig = async (
    agentId: string,
    config: AgentShareConfigPatch,
    options: { notice?: AgentShareAuthorizationNotice } = {},
  ): Promise<NormalizedAgentShareItem | null> =>
    this.withScopedAgentLock(
      agentId,
      async (tx) => {
        const { slug: _slug, ...patch } = config as AgentShareConfigPatch & { slug?: unknown };
        await assertFeaturedWorks(this.validateFeaturedWorks, tx, agentId, patch.featuredWorkIds);
        const setEntries = Object.entries(patch).filter(([, v]) => v !== undefined);

        let configExpr = sql`COALESCE(${agentShares.shareConfig}, '{}'::jsonb)`;
        if (setEntries.length > 0) {
          configExpr = sql`${configExpr} || ${JSON.stringify(Object.fromEntries(setEntries))}::jsonb`;
        }

        const [updated] = await tx
          .update(agentShares)
          .set({
            shareConfig: sql<AgentShareConfig>`${configExpr}`,
            updatedAt: new Date(),
          })
          .where(eq(agentShares.agentId, agentId))
          .returning();

        if (!updated) return null;

        return { ...updated, shareConfig: normalizeAgentShareConfig(updated.shareConfig) };
      },
      options.notice,
    );

  /**
   * Update share visibility for an Agent in the model's owning scope. This is also the
   * "turn sharing off" path (`private`): the row, its id and its custom slug
   * are all preserved, so flipping back to `link` republishes the exact same
   * URL the owner already handed out.
   */
  updateVisibility = async (
    agentId: string,
    visibility: AgentShareVisibility,
  ): Promise<NormalizedAgentShareItem | null> =>
    this.withScopedAgentLock(agentId, async (tx) => {
      const [updated] = await tx
        .update(agentShares)
        .set({ updatedAt: new Date(), visibility })
        .where(eq(agentShares.agentId, agentId))
        .returning();

      if (!updated) return null;

      return { ...updated, shareConfig: normalizeAgentShareConfig(updated.shareConfig) };
    });

  /**
   * Validate and persist a custom URL slug for this share.
   *
   * Uniqueness is checked application-side (`share_config->>'slug'` has no DB
   * index/constraint — see the field's JSDoc in the schema). The `agents.id
   * FOR UPDATE` lock only serializes writes on the SAME agent; two agents
   * racing for the same slug hold different row locks and would both pass a
   * plain conflict-check SELECT (neither sees the other's uncommitted write),
   * so the check is additionally serialized on a transaction-scoped advisory
   * lock keyed by the slug itself.
   *
   * `slug: null` clears the custom slug (removes the jsonb key) — the share
   * then resolves only by its raw id again.
   */
  updateSlug = async (
    agentId: string,
    slug: string | null,
  ): Promise<NormalizedAgentShareItem | null> => {
    if (slug === null) {
      return this.withScopedAgentLock(agentId, async (tx) => {
        const [updated] = await tx
          .update(agentShares)
          .set({
            shareConfig: sql<AgentShareConfig>`COALESCE(${agentShares.shareConfig}, '{}'::jsonb) - 'slug'`,
            updatedAt: new Date(),
          })
          .where(eq(agentShares.agentId, agentId))
          .returning();

        if (!updated) return null;

        return { ...updated, shareConfig: normalizeAgentShareConfig(updated.shareConfig) };
      });
    }

    const rejection = getShareSlugRejection(slug);
    if (rejection) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: rejection });
    }

    return this.withScopedAgentLock(agentId, async (tx) => {
      if (await AgentShareModel.isShareSlugTaken(tx, slug, agentId)) {
        throw new TRPCError({ code: 'CONFLICT', message: 'SHARE_SLUG_TAKEN' });
      }

      const [updated] = await tx
        .update(agentShares)
        .set({
          shareConfig: sql<AgentShareConfig>`COALESCE(${agentShares.shareConfig}, '{}'::jsonb) || ${JSON.stringify({ slug })}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(agentShares.agentId, agentId))
        .returning();

      if (!updated) return null;

      return { ...updated, shareConfig: normalizeAgentShareConfig(updated.shareConfig) };
    });
  };

  /**
   * Hard-delete the agent's share record, dropping its id and custom slug for
   * good.
   *
   * NOT the "turn sharing off" path — that is `updateVisibility(agentId,
   * 'private')`, which keeps the link resumable. No product flow calls this
   * today; it stays as the model-level primitive for a genuine, irreversible
   * teardown (and lets tests build the "share row replaced" scenario that
   * `isRunStillAuthorized` guards against).
   */
  deleteByAgentId = async (agentId: string): Promise<AgentShareItem | null> =>
    this.withScopedAgentLock(agentId, async (tx) => {
      const [deleted] = await tx
        .delete(agentShares)
        .where(eq(agentShares.agentId, agentId))
        .returning();

      return deleted ?? null;
    });

  /**
   * Read the CURRENT `maxMessagesPerVisitor` cap for an
   * agent's share, bypassing any snapshot a caller might already be holding —
   * intended to be called from inside the SAME locked transaction a
   * visitor-abuse guard uses to recount and insert, so a cap reduction the
   * owner just made is always the number actually enforced, not a stale value
   * read earlier in the request. `shareId` is returned alongside for the same
   * staleness reason: it identifies which live share instance a newly created
   * visitor topic should be scoped to. `tipsEnabled` rides along so a charge
   * that refuses a run names the refusal the share's current setting implies.
   *
   * Falls back to `normalizeAgentShareConfig`'s defaults exactly like every
   * other reader of `agentShares.shareConfig`.
   */
  static readCurrentVisitorCaps = async (
    db: LobeChatDatabase,
    agentId: string,
  ): Promise<
    Pick<
      NormalizedAgentShareConfig,
      'maxMessagesPerVisitor' | 'monthlySpendLimit' | 'tipsEnabled'
    > & {
      shareId: string | null;
      workspaceId: string | null;
    }
  > => {
    const [row] = await db
      .select({
        id: agentShares.id,
        shareConfig: agentShares.shareConfig,
        workspaceId: agents.workspaceId,
      })
      .from(agentShares)
      .innerJoin(agents, eq(agentShares.agentId, agents.id))
      .where(eq(agentShares.agentId, agentId));

    const normalized = normalizeAgentShareConfig(row?.shareConfig ?? null);
    return {
      maxMessagesPerVisitor: normalized.maxMessagesPerVisitor,
      monthlySpendLimit: normalized.monthlySpendLimit,
      shareId: row?.id ?? null,
      tipsEnabled: normalized.tipsEnabled,
      workspaceId: row?.workspaceId ?? null,
    };
  };

  /**
   * Serialize the per-share upload cap decision, to be called from inside the
   * reservation transaction BEFORE the usage is counted. The cap is a sum over
   * two tables (settled visitor files + live reservations) that no row lock
   * covers, and the only lock the reservation itself takes — the creator's
   * users row, inside the deployment's quota check — comes AFTER the caller's
   * admission hook. Without this barrier two concurrent visitors both read the
   * pre-insert sum and both slip under the cap. Transaction-scoped advisory
   * lock keyed by share id (same pattern as the slug barrier), released
   * automatically at commit/rollback.
   */
  static lockUploadAdmission = async (tx: LobeChatDatabase, shareId: string): Promise<void> => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`agent_share_upload:${shareId}`}))`,
    );
  };

  /**
   * Whether an in-flight visitor run is STILL authorized to continue: the
   * agent's share row must exist, still be the SAME instance the run was
   * authorized against (`shareId`), and still admit the visitor ({@link admits}):
   * `link`, or `card` with the visitor's grant.
   *
   * Turning sharing off flips `visibility` to `private` and KEEPS the row, so
   * a disable → re-enable cycle deliberately resumes the same link and must
   * not invalidate anything: the visibility check alone covers the pause. The
   * id comparison still guards the cases where the row genuinely goes away and
   * comes back as a different instance — a hard delete (`deleteByAgentId`) or
   * the agent being deleted and recreated under the same id.
   *
   * The Agent is the sole source of ownership and Workspace scope. Transfers
   * are blocked while a share row exists, including paused shares.
   *
   * Deliberately cheap (one indexed lookup + a primary-key join): it runs once
   * per runtime step. Returns `false` — never throws — for an ordinary
   * "no longer authorized" outcome; a THROWN error must be treated as
   * unauthorized too by the caller (fail closed, never fail open).
   */
  static isRunStillAuthorized = async (
    db: LobeChatDatabase,
    params: { agentId: string; shareId: string; visitorUserId?: string },
  ): Promise<boolean> => {
    const [share] = await db
      .select({ id: agentShares.id })
      .from(agentShares)
      .innerJoin(agents, eq(agentShares.agentId, agents.id))
      .where(
        and(
          eq(agentShares.agentId, params.agentId),
          notTrashed(agents.isDeleted),
          AgentShareModel.admits(params.visitorUserId),
        ),
      )
      .limit(1);

    return !!share && share.id === params.shareId;
  };

  /** See {@link agentShareAdmits}. */
  static admits = agentShareAdmits;

  /** {@link admits} for a share already read: one grant lookup when it is a `card` share. */
  static admitsVisitor = async (
    db: LobeChatDatabase,
    share: { shareId: string; visibility: string },
    visitorUserId: string,
  ): Promise<boolean> => {
    if (share.visibility === 'link') return true;
    if (share.visibility !== 'card') return false;
    const [grant] = await db
      .select({ id: agentShareGrants.id })
      .from(agentShareGrants)
      .where(
        and(
          eq(agentShareGrants.shareId, share.shareId),
          eq(agentShareGrants.userId, visitorUserId),
          isNull(agentShareGrants.revokedAt),
        ),
      )
      .limit(1);
    return !!grant;
  };

  /**
   * Admit a person to a share through the owner's card they added the Agent from, sent at
   * `issuedAt`. Idempotent: a live grant keeps its first source. A revoked grant is restored
   * only by a card the owner sent after revoking it, so redeeming an older card again does not
   * undo the withdrawal. Returns whether the person holds a live grant afterwards.
   */
  static grant = async (
    db: Pick<LobeChatDatabase, 'insert'>,
    params: { issuedAt: Date; shareId: string; source: AgentShareGrantSource; userId: string },
  ): Promise<boolean> => {
    const { issuedAt, ...values } = params;
    const [row] = await db
      .insert(agentShareGrants)
      .values(values)
      .onConflictDoUpdate({
        set: { createdAt: sql`now()`, revokedAt: null, source: values.source },
        setWhere: and(
          isNotNull(agentShareGrants.revokedAt),
          lt(agentShareGrants.revokedAt, issuedAt),
        ),
        target: [agentShareGrants.shareId, agentShareGrants.userId],
      })
      .returning({ id: agentShareGrants.id });
    if (row) return true;
    // Neither inserted nor restored: the grant is either already live or revoked after this card.
    const [live] = await (db as LobeChatDatabase)
      .select({ id: agentShareGrants.id })
      .from(agentShareGrants)
      .where(
        and(
          eq(agentShareGrants.shareId, values.shareId),
          eq(agentShareGrants.userId, values.userId),
          isNull(agentShareGrants.revokedAt),
        ),
      )
      .limit(1);
    return !!live;
  };

  /**
   * Admit a person because the share's owner approved their request to use the Agent
   * (`channel_agent_grants`). The owner's decision is newer than any earlier withdrawal, so it
   * restores a revoked grant, and it takes over the source of a live one: a request grant is also
   * what lets {@link resolveShareVisitorDeviceAccess} admit the person to the device without being
   * in the owner's address book. Idempotent.
   *
   * `allChannels` records an approval for every Channel (`AgentShareGrantSource`). An approval for
   * one Channel never narrows a live one for every Channel: the person is already admitted
   * everywhere, and revoking that broader request is what takes it back.
   *
   * Admitting someone not already admitted, or turning their card grant into a request grant, is
   * an `agent_share.person_grant` change by `options.actorUserId`, reported to
   * `options.onAuthorizationChange` in the same transaction.
   *
   * Returns `widened`: whether this call made the person's grant one for every Channel where it
   * was not, so the caller can record that even when the request's own status did not change.
   */
  static grantByRequest = async (
    db: LobeChatDatabase,
    params: {
      allChannels?: boolean;
      channelId: string;
      grantId: string;
      shareId: string;
      userId: string;
    },
    options: { actorUserId: string; onAuthorizationChange?: AgentShareAuthorizationObserver },
  ): Promise<{ widened: boolean }> => {
    const source: Extract<AgentShareGrantSource, { type: 'request' }> = {
      ...(params.allChannels ? { allChannels: true as const } : {}),
      channelId: params.channelId,
      grantId: params.grantId,
      type: 'request',
    };
    const person = and(
      eq(agentShareGrants.shareId, params.shareId),
      eq(agentShareGrants.userId, params.userId),
    );
    return db.transaction(async (transaction) => {
      const tx = transaction as LobeChatDatabase;
      // Returns a row only when this statement admitted the person (inserted or restored a
      // revoked grant). A concurrent approval waits on the same row and then finds it live, so
      // a double click or a retried request reports one admission, not two. A read before the
      // write could not tell: `FOR UPDATE` locks nothing while the grant does not exist yet.
      const [admitted] = await tx
        .insert(agentShareGrants)
        .values({ shareId: params.shareId, source, userId: params.userId })
        .onConflictDoUpdate({
          set: { revokedAt: null, source },
          setWhere: isNotNull(agentShareGrants.revokedAt),
          target: [agentShareGrants.shareId, agentShareGrants.userId],
        })
        .returning({ id: agentShareGrants.id });

      const after = { shareId: params.shareId, source: source.type, userId: params.userId };
      if (admitted) {
        await AgentShareModel.reportPersonGrant(tx, options.onAuthorizationChange, {
          actorUserId: options.actorUserId,
          after,
          before: null,
          shareId: params.shareId,
        });
        return { widened: !!source.allChannels };
      }

      // Already admitted, and the upsert keeps the conflicting row locked, so no revoke slips in
      // between: the approval takes over the live grant's source. Turning a card grant into a
      // request grant is reported as well, since a request grant also admits the person to the
      // device outside the address book.
      const [live] = await tx
        .select({ source: agentShareGrants.source })
        .from(agentShareGrants)
        .where(and(person, isNull(agentShareGrants.revokedAt)))
        .limit(1);
      const wasAllChannels = live?.source.type === 'request' && !!live.source.allChannels;
      if (!source.allChannels && wasAllChannels) return { widened: false };
      await tx
        .update(agentShareGrants)
        .set({ source: takeOverGrantSource(source, live?.source) })
        .where(and(person, isNull(agentShareGrants.revokedAt)));
      const widened = !!source.allChannels && !wasAllChannels;
      if (!live || live.source.type === source.type) return { widened };
      await AgentShareModel.reportPersonGrant(tx, options.onAuthorizationChange, {
        actorUserId: options.actorUserId,
        after,
        before: { ...after, source: live.source.type },
        shareId: params.shareId,
      });
      return { widened };
    });
  };

  /** Report one person admitted to (`after`) or removed from (`before`) a share. */
  private static reportPersonGrant = async (
    tx: LobeChatDatabase,
    observer: AgentShareAuthorizationObserver | undefined,
    params: {
      actorUserId: string;
      after: AgentSharePersonGrantAuthorizationSnapshot | null;
      before: AgentSharePersonGrantAuthorizationSnapshot | null;
      shareId: string;
    },
  ) => {
    if (!observer) return;
    const [share] = await tx
      .select({ agentId: agentShares.agentId, workspaceId: agents.workspaceId })
      .from(agentShares)
      .innerJoin(agents, eq(agents.id, agentShares.agentId))
      .where(eq(agentShares.id, params.shareId))
      .limit(1);
    if (!share) return;

    await observer({
      actorUserId: params.actorUserId,
      agentId: share.agentId,
      changes: [{ after: params.after, before: params.before, kind: 'agent_share.person_grant' }],
      workspaceId: share.workspaceId,
    });
  };

  /**
   * Of `userIds`, those a live grant admits because the owner approved their request (see
   * {@link grantByRequest}), rather than a card they added the Agent from.
   */
  static requestGrantedUserIds = async (
    db: LobeChatDatabase,
    shareId: string,
    userIds: string[],
  ): Promise<string[]> => {
    if (!userIds.length) return [];
    const rows = await db
      .select({ userId: agentShareGrants.userId })
      .from(agentShareGrants)
      .where(
        and(
          eq(agentShareGrants.shareId, shareId),
          inArray(agentShareGrants.userId, userIds),
          isNull(agentShareGrants.revokedAt),
          sql`${agentShareGrants.source} ->> 'type' = 'request'`,
        ),
      );
    return rows.map((row) => row.userId);
  };

  /** The people this Agent's share admits by card, newest first, for its owner. */
  listGrants = async (agentId: string): Promise<AgentShareGrantItem[]> => {
    const share = await this.getByAgentId(agentId);
    if (!share) return [];
    return this.db
      .select({
        createdAt: agentShareGrants.createdAt,
        user: {
          avatar: users.avatar,
          fullName: users.fullName,
          id: users.id,
          username: users.username,
        },
      })
      .from(agentShareGrants)
      .innerJoin(users, eq(users.id, agentShareGrants.userId))
      .where(and(eq(agentShareGrants.shareId, share.id), isNull(agentShareGrants.revokedAt)))
      .orderBy(desc(agentShareGrants.createdAt));
  };

  /**
   * Withdraw a person's card grant. The row stays, marked revoked, so the cards they already hold
   * cannot restore it; only a card the owner sends afterwards can. Under the same Agent row lock
   * as every share mutation, so a run admitted before the revoke is stopped at its next step by
   * `isRunStillAuthorized`.
   */
  revokeGrant = async (agentId: string, userId: string): Promise<boolean> =>
    !!(await this.withScopedAgentLock(agentId, async (tx) => {
      const [share] = await tx
        .select({ id: agentShares.id })
        .from(agentShares)
        .where(eq(agentShares.agentId, agentId))
        .limit(1);
      if (!share) return false;
      const removed = await tx
        .update(agentShareGrants)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(agentShareGrants.shareId, share.id),
            eq(agentShareGrants.userId, userId),
            isNull(agentShareGrants.revokedAt),
          ),
        )
        .returning({ id: agentShareGrants.id, source: agentShareGrants.source });
      const [grant] = removed;
      if (!grant) return false;

      await AgentShareModel.reportPersonGrant(tx, this.onAuthorizationChange, {
        actorUserId: this.userId,
        after: null,
        before: { shareId: share.id, source: grant.source.type, userId },
        shareId: share.id,
      });
      return true;
    }));

  /**
   * Withdraw the grant a person holds because the owner approved their access request `grantId`
   * ({@link grantByRequest}), as {@link revokeGrant} does. A grant that came from anything else (a
   * card the owner sent, a later request) is left alone.
   *
   * `handOverTo` names, under the Agent row lock this takes, another approval of theirs still
   * standing: the grant then rests on that one instead of being withdrawn (as one for a single
   * Channel), since its Channel still admits them through it. Otherwise a card grant the request
   * took over is given back (`grantSourceAfterRevoke`). Returns `withdrawn`, `handed_over`,
   * `card_restored`, or false when the grant did not rest on `grantId`.
   */
  revokeRequestGrant = async (
    agentId: string,
    userId: string,
    grantId: string,
    options: {
      handOverTo?: (
        tx: LobeChatDatabase,
      ) => Promise<{ channelId: string; grantId: string } | undefined>;
    } = {},
  ): Promise<'card_restored' | 'handed_over' | 'withdrawn' | false> =>
    (await this.withScopedAgentLock(agentId, async (tx) => {
      const [share] = await tx
        .select({ id: agentShares.id })
        .from(agentShares)
        .where(eq(agentShares.agentId, agentId))
        .limit(1);
      if (!share) return false;
      const onThisRequest = and(
        eq(agentShareGrants.shareId, share.id),
        eq(agentShareGrants.userId, userId),
        isNull(agentShareGrants.revokedAt),
        sql`${agentShareGrants.source} ->> 'type' = 'request'`,
        sql`${agentShareGrants.source} ->> 'grantId' = ${grantId}`,
      );
      // Locked, and written only while it still rests on `grantId`: an approval landing meanwhile
      // (`grantByRequest`) must not be overwritten with what was derived from the older source.
      const [live] = await tx
        .select({ id: agentShareGrants.id, source: agentShareGrants.source })
        .from(agentShareGrants)
        .where(onThisRequest)
        .limit(1)
        .for('update');
      if (!live) return false;
      const after = grantSourceAfterRevoke(
        live.source,
        options.handOverTo && (await options.handOverTo(tx)),
      );
      const [written] = await tx
        .update(agentShareGrants)
        .set(after.outcome === 'withdrawn' ? { revokedAt: new Date() } : { source: after.source })
        .where(and(eq(agentShareGrants.id, live.id), onThisRequest))
        .returning({ id: agentShareGrants.id });
      if (!written) return false;
      if (after.outcome === 'handed_over') return after.outcome;
      const person = { shareId: share.id, userId };
      // Withdrawn, or back to a card, which unlike a request grant does not admit them to the
      // device outside the address book: either narrows what they reach.
      await AgentShareModel.reportPersonGrant(tx, this.onAuthorizationChange, {
        actorUserId: this.userId,
        after: after.outcome === 'withdrawn' ? null : { ...person, source: 'card' },
        before: { ...person, source: 'request' },
        shareId: share.id,
      });
      return after.outcome;
    })) ?? false;

  /**
   * Resolve public share metadata and derive ownership and billing scope from
   * the Agent. Sharing prevents transfers, so no separate tenancy snapshot is needed.
   */
  static findByShareId = async (db: LobeChatDatabase, shareId: string) => {
    if (!isUuid(shareId)) return null;

    const [share] = await db
      .select({
        // Server-side only: which harness runs the Agent decides which grants
        // apply (a Claude Code / Codex Agent has no LobeHub tools).
        agentAgencyConfig: agents.agencyConfig,
        agentAvatar: agents.avatar,
        agentBackgroundColor: agents.backgroundColor,
        // Server-side only: the profile counts the tools `autoGrantAgentTools`
        // opens from the Agent's own tool settings.
        agentChatConfig: agents.chatConfig,
        agentCreatedAt: agents.createdAt,
        agentDescription: agents.description,
        agentId: agentShares.agentId,
        // Model identity is for a server-side capability lookup only (what
        // media a visitor may attach); the visitor payload never carries it.
        agentModel: agents.model,
        agentName: agents.name,
        agentOpeningQuestions: agents.openingQuestions,
        agentPlugins: agents.plugins,
        agentProvider: agents.provider,
        agentSlug: agents.slug,
        agentTags: agents.tags,
        agentTitle: agents.title,
        // Creator identity for the visitor-facing profile. Left-joined on the
        // owner rather than read through a second query: the share page needs
        // it on its only round trip alongside the Agent's Workspace scope.
        ownerAvatar: users.avatar,
        ownerFullName: users.fullName,
        ownerId: agents.userId,
        ownerUsername: users.username,
        shareConfig: agentShares.shareConfig,
        shareId: agentShares.id,
        userViewCount: agentShares.userViewCount,
        visibility: agentShares.visibility,
        workspaceId: agents.workspaceId,
        // Lets the owner's "settings" link land inside the share's Workspace
        // route instead of whichever Workspace happens to be active.
        workspaceSlug: workspaces.slug,
      })
      .from(agentShares)
      .innerJoin(agents, eq(agentShares.agentId, agents.id))
      .leftJoin(users, eq(agents.userId, users.id))
      .leftJoin(workspaces, eq(agents.workspaceId, workspaces.id))
      .where(and(eq(agentShares.id, shareId), notTrashed(agents.isDeleted)))
      .limit(1);

    if (!share) return null;

    return {
      ...share,
      agentAvatar: normalizeInboxAgentAvatar(share.agentAvatar, { slug: share.agentSlug }),
      agentOpeningQuestions: share.agentOpeningQuestions ?? [],
      agentTags: share.agentTags ?? [],
      agentTitle: normalizeInboxAgentTitle(share.agentTitle, { slug: share.agentSlug }),
      shareConfig: normalizeAgentShareConfig(share.shareConfig),
    };
  };

  /**
   * Resolve a share by its custom `slug` (application-level lookup into
   * `share_config->>'slug'`, no DB index) or, failing that pattern, by its
   * `id` when the input looks like a UUID. Returns a share of ANY visibility
   * — callers must run their own access check (see
   * `findByShareIdWithAccessCheck`) before exposing the result.
   */
  static findBySlugOrId = async (db: LobeChatDatabase, slugOrId: string) => {
    if (isUuid(slugOrId)) {
      return AgentShareModel.findByShareId(db, slugOrId);
    }

    // Stored slugs are always lowercase (enforced in `updateSlug`), so
    // lowercase the input to keep share URLs case-insensitive.
    const slug = slugOrId.toLowerCase();

    const [share] = await db
      .select({ id: agentShares.id })
      .from(agentShares)
      .where(sql`${agentShares.shareConfig} ->> 'slug' = ${slug}`)
      .limit(1);

    if (!share) return null;

    return AgentShareModel.findByShareId(db, share.id);
  };

  /** Increment the successful page-view counter after access has been granted. */
  static incrementUserViewCount = async (db: LobeChatDatabase, shareId: string) => {
    await db
      .update(agentShares)
      .set({ userViewCount: sql`${agentShares.userViewCount} + 1` })
      .where(eq(agentShares.id, shareId));
  };

  /**
   * Enforce private-share owner access on an already-resolved share row.
   * Kept as the single access-check implementation so callers that already
   * hold a resolved row (e.g. via `findBySlugOrId`) don't need a second
   * lookup just to reuse the gate.
   *
   * `viewerId` is empty for a signed-out caller, which is never the owner.
   */
  static assertShareAccess = (
    share: Pick<AgentShareData, 'ownerId' | 'visibility'>,
    viewerId: string | null | undefined,
  ): void => {
    const isOwner = !!viewerId && viewerId === share.ownerId;
    // NOT_FOUND, not FORBIDDEN: a paused (private) share must be
    // indistinguishable from a share that never existed, otherwise a
    // stranger can probe custom slugs / ids to learn which private shares
    // exist. Only the owner ever sees the private row.
    // A `card` share admits its grantees in their Channels only, never through its link page.
    if (!isOwner && share.visibility !== 'link') {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Share not found' });
    }
  };

  /** Resolve a share and enforce private-share owner access. */
  static findByShareIdWithAccessCheck = async (
    db: LobeChatDatabase,
    shareId: string,
    viewerId: string,
  ): Promise<AgentShareData> => {
    const share = await AgentShareModel.findByShareId(db, shareId);

    if (!share) throw new TRPCError({ code: 'NOT_FOUND', message: 'Share not found' });

    AgentShareModel.assertShareAccess(share, viewerId);

    return share;
  };
}
