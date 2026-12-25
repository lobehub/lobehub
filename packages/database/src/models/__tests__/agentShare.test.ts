// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import type { AgentShareConfig } from '../../schemas';
import { agents, agentShares, topics, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentShareModel } from '../agentShare';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-share-test-user';
const otherUserId = 'agent-share-test-other-user';
const agentId = 'agent-share-test-agent';
const otherAgentId = 'agent-share-test-other-agent';
const workspaceAgentId = 'agent-share-test-workspace-agent';
const workspaceId = 'agent-share-test-workspace';
const otherWorkspaceId = 'agent-share-test-other-workspace';

const agentShareModel = new AgentShareModel(serverDB, userId);
const otherAgentShareModel = new AgentShareModel(serverDB, otherUserId);
const workspaceAgentShareModel = new AgentShareModel(serverDB, userId, workspaceId);
const otherWorkspaceAgentShareModel = new AgentShareModel(serverDB, userId, otherWorkspaceId);

describe('AgentShareModel', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.transaction(async (tx) => {
      await tx.insert(users).values([{ id: userId }, { id: otherUserId }]);
      await tx.insert(workspaces).values([
        {
          id: workspaceId,
          name: 'Agent Share Test Workspace',
          primaryOwnerId: userId,
          slug: 'agent-share-test-workspace',
        },
        {
          id: otherWorkspaceId,
          name: 'Other Agent Share Test Workspace',
          primaryOwnerId: userId,
          slug: 'agent-share-test-other-workspace',
        },
      ]);
      await tx.insert(agents).values([
        {
          avatar: '🤯',
          backgroundColor: '#000000',
          description: 'Shareable agent',
          id: agentId,
          name: 'Shareable Agent',
          plugins: ['mcp-pinned', { identifier: 'builtin-calculator', mode: 'disabled' }],
          // Explicit (the column defaults to random words): `create` seeds the
          // share slug from it, so tests below can assert the exact value.
          slug: 'shareable-agent',
          title: 'Shareable Agent Title',
          userId,
        },
        { id: otherAgentId, title: 'Other Agent', userId: otherUserId },
        { id: workspaceAgentId, userId, workspaceId },
      ]);
    });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  describe('create', () => {
    it('creates a share with conservative defaults', async () => {
      const share = await agentShareModel.create(agentId);

      expect(share).not.toBeNull();
      expect(share).toMatchObject({
        agentId,
        shareConfig: {
          allowCreatorViewSessions: true,
          allowReadMemory: false,
          maxMessagesPerVisitor: 100,
          toolGrants: [],
        },
        userViewCount: 0,
        visibility: 'private',
      });
      expect(share!.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(share!.shareConfig).not.toHaveProperty('guestEnabled');
      expect(share!.shareConfig).not.toHaveProperty('maxGuestTopics');
      expect(share!.shareConfig).not.toHaveProperty('filePermissionConfig');
    });

    it('preserves the first share when creation conflicts', async () => {
      const first = await agentShareModel.create(agentId, 'private');
      const second = await agentShareModel.create(agentId, 'link');

      expect(second).toEqual(first);
      const rows = await serverDB
        .select()
        .from(agentShares)
        .where(eq(agentShares.agentId, agentId));
      expect(rows).toHaveLength(1);
      expect(rows[0].visibility).toBe('private');
    });

    it('marks only a newly inserted share for default grants', async () => {
      const created = await agentShareModel.create(agentId, 'link');
      expect(created.shareConfig.seedDefaultGrants).toBe(true);

      await agentShareModel.updateConfig(agentId, {
        seedDefaultGrants: false,
        toolGrants: [{ identifier: 'search' }],
      });
      // Re-enabling returns the existing row and must not re-arm the marker.
      const again = await agentShareModel.create(agentId, 'link');

      expect(again.shareConfig.seedDefaultGrants).toBe(false);
      expect(again.shareConfig.toolGrants).toEqual([{ identifier: 'search' }]);
    });

    describe('profile slug seed', () => {
      it("seeds the share slug from the agent's own profile slug", async () => {
        await serverDB
          .update(agents)
          .set({ slug: 'wild-built-using' })
          .where(eq(agents.id, agentId));

        const share = await agentShareModel.create(agentId, 'link');

        expect(share.shareConfig.slug).toBe('wild-built-using');
        expect(await AgentShareModel.findBySlugOrId(serverDB, 'wild-built-using')).toMatchObject({
          agentId,
        });
      });

      it('leaves the slug unset when another share already holds it', async () => {
        // Agent slugs are unique per owner only, so two owners can both have
        // an agent called `shared-name`; the share slug namespace is global.
        await serverDB.update(agents).set({ slug: 'shared-name' }).where(eq(agents.id, agentId));
        await serverDB
          .update(agents)
          .set({ slug: 'shared-name' })
          .where(eq(agents.id, otherAgentId));

        const first = await otherAgentShareModel.create(otherAgentId, 'link');
        const second = await agentShareModel.create(agentId, 'link');

        expect(first.shareConfig.slug).toBe('shared-name');
        expect(second.shareConfig.slug).toBeUndefined();
        expect(await AgentShareModel.findBySlugOrId(serverDB, 'shared-name')).toMatchObject({
          agentId: otherAgentId,
        });
      });

      it.each([
        ['reserved word', 'settings'],
        ['too short for a share slug', 'ab'],
      ])('leaves the slug unset when the profile slug is a %s', async (_, slug) => {
        await serverDB.update(agents).set({ slug }).where(eq(agents.id, agentId));

        const share = await agentShareModel.create(agentId, 'link');

        expect(share.shareConfig.slug).toBeUndefined();
      });

      it('does not touch the slug of an existing share on re-create', async () => {
        await serverDB.update(agents).set({ slug: 'first-name' }).where(eq(agents.id, agentId));
        await agentShareModel.create(agentId, 'link');
        await agentShareModel.updateSlug(agentId, null);
        await serverDB.update(agents).set({ slug: 'second-name' }).where(eq(agents.id, agentId));

        const recreated = await agentShareModel.create(agentId, 'link');

        expect(recreated.shareConfig.slug).toBeUndefined();
      });
    });

    it('rejects missing, foreign, and workspace agents from personal scope', async () => {
      await expect(agentShareModel.create('missing-agent')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(agentShareModel.create(otherAgentId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(agentShareModel.create(workspaceAgentId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });

    it('creates a share scoped to the workspace', async () => {
      const share = await workspaceAgentShareModel.create(workspaceAgentId, 'link');

      expect(share).toMatchObject({
        agentId: workspaceAgentId,
        visibility: 'link',
      });
      await expect(
        otherWorkspaceAgentShareModel.getByAgentId(workspaceAgentId),
      ).resolves.toBeNull();
    });
  });

  describe('Agent-derived workspace scope', () => {
    it('resolves runtime identity and limits without a duplicated share scope', async () => {
      const [share] = await serverDB
        .insert(agentShares)
        .values({
          agentId: workspaceAgentId,
          shareConfig: { maxMessagesPerVisitor: 3, monthlySpendLimit: 2.5 },
          visibility: 'link',
        })
        .returning();

      await expect(AgentShareModel.findByShareId(serverDB, share.id)).resolves.toMatchObject({
        agentId: workspaceAgentId,
        ownerId: userId,
        shareId: share.id,
        workspaceId,
        workspaceSlug: 'agent-share-test-workspace',
      });
      await expect(
        AgentShareModel.readCurrentVisitorCaps(serverDB, workspaceAgentId),
      ).resolves.toMatchObject({
        maxMessagesPerVisitor: 3,
        monthlySpendLimit: 2.5,
        shareId: share.id,
        workspaceId,
      });
      await expect(
        AgentShareModel.isRunStillAuthorized(serverDB, {
          agentId: workspaceAgentId,
          shareId: share.id,
        }),
      ).resolves.toBe(true);
    });

    it('scopes owner mutations and administrator pause through the Agent', async () => {
      const [share] = await serverDB
        .insert(agentShares)
        .values({
          agentId: workspaceAgentId,
          visibility: 'link',
        })
        .returning();

      await expect(
        otherWorkspaceAgentShareModel.updateVisibility(workspaceAgentId, 'private'),
      ).resolves.toBeNull();
      await expect(agentShareModel.getByAgentId(workspaceAgentId)).resolves.toBeNull();
      await expect(
        otherWorkspaceAgentShareModel.deleteByAgentId(workspaceAgentId),
      ).resolves.toBeNull();
      await expect(
        AgentShareModel.forceDisableWorkspaceShare(serverDB, otherWorkspaceId, share.id, {
          actorUserId: userId,
        }),
      ).resolves.toBeNull();
      await expect(
        workspaceAgentShareModel.updateConfig(workspaceAgentId, { maxMessagesPerVisitor: 4 }),
      ).resolves.toMatchObject({
        id: share.id,
        shareConfig: { maxMessagesPerVisitor: 4 },
        visibility: 'link',
      });
      await expect(
        AgentShareModel.listWorkspaceSharesForAudit(serverDB, workspaceId, {
          limit: 50,
          offset: 0,
        }),
      ).resolves.toEqual([
        expect.objectContaining({ agentId: workspaceAgentId, shareId: share.id }),
      ]);
      await expect(
        AgentShareModel.listWorkspaceSharesForAudit(serverDB, otherWorkspaceId, {
          limit: 50,
          offset: 0,
        }),
      ).resolves.toEqual([]);
      await expect(
        AgentShareModel.forceDisableWorkspaceShare(serverDB, workspaceId, share.id, {
          actorUserId: userId,
        }),
      ).resolves.toMatchObject({
        shareId: share.id,
        visibility: 'private',
      });
    });
  });

  describe('workspace administrator operations', () => {
    it('rechecks Workspace mutation authority after taking the Agent lock', async () => {
      const authorizeMutation = vi.fn().mockRejectedValue(new Error('stale-authority'));
      const model = new AgentShareModel(serverDB, userId, workspaceId, { authorizeMutation });

      await expect(model.create(workspaceAgentId, 'link')).rejects.toThrow('stale-authority');
      expect(authorizeMutation).toHaveBeenCalledWith(expect.anything(), workspaceAgentId);
      await expect(model.getByAgentId(workspaceAgentId)).resolves.toBeNull();
    });

    it('lists only minimal audit metadata and force-disables within the workspace', async () => {
      const workspaceShare = await workspaceAgentShareModel.create(workspaceAgentId, 'link');
      await workspaceAgentShareModel.updateConfig(workspaceAgentId, {
        allowCreatorViewSessions: true,
        toolGrants: [{ identifier: 'private-tool' }],
      });
      await agentShareModel.create(agentId, 'link');

      const auditRows = await AgentShareModel.listWorkspaceSharesForAudit(serverDB, workspaceId, {
        limit: 50,
        offset: 0,
      });

      expect(auditRows).toHaveLength(1);
      expect(auditRows[0]).toMatchObject({
        agentId: workspaceAgentId,
        ownerId: userId,
        shareId: workspaceShare.id,
        shareVisibility: 'link',
        userViewCount: 0,
      });
      expect(auditRows[0]).not.toHaveProperty('shareConfig');
      expect(auditRows[0]).not.toHaveProperty('agentTitle');

      await expect(
        AgentShareModel.forceDisableWorkspaceShare(serverDB, otherWorkspaceId, workspaceShare.id, {
          actorUserId: userId,
        }),
      ).resolves.toBeNull();
      await expect(
        AgentShareModel.forceDisableWorkspaceShare(serverDB, workspaceId, workspaceShare.id, {
          actorUserId: userId,
        }),
      ).resolves.toMatchObject({
        agentId: workspaceAgentId,
        shareId: workspaceShare.id,
        visibility: 'private',
      });
      await expect(workspaceAgentShareModel.getByAgentId(workspaceAgentId)).resolves.toMatchObject({
        visibility: 'private',
      });
    });

    it('rechecks administrator authority after taking the Agent lock', async () => {
      const workspaceShare = await workspaceAgentShareModel.create(workspaceAgentId, 'link');
      const authorizeMutation = vi.fn().mockRejectedValue(new Error('stale-admin-authority'));

      await expect(
        AgentShareModel.forceDisableWorkspaceShare(serverDB, workspaceId, workspaceShare.id, {
          actorUserId: userId,
          authorizeMutation,
        }),
      ).rejects.toThrow('stale-admin-authority');
      expect(authorizeMutation).toHaveBeenCalledWith(expect.anything(), workspaceAgentId);
      await expect(workspaceAgentShareModel.getByAgentId(workspaceAgentId)).resolves.toMatchObject({
        visibility: 'link',
      });
    });
  });

  describe('owner operations', () => {
    it('persists demo cases independently and retains them through unrelated patches', async () => {
      await agentShareModel.create(agentId);
      const demoCases = [
        { prompt: 'Review this change', description: 'Identify regression risks' },
      ];
      await agentShareModel.updateConfig(agentId, { demoCases });
      await agentShareModel.updateConfig(agentId, { maxMessagesPerVisitor: 8 });
      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.demoCases).toEqual(
        demoCases,
      );
      expect(
        (await AgentShareModel.findBySlugOrId(serverDB, 'shareable-agent'))?.shareConfig.demoCases,
      ).toEqual(demoCases);
      const [agent] = await serverDB
        .select({ openingQuestions: agents.openingQuestions })
        .from(agents)
        .where(eq(agents.id, agentId));
      expect(agent.openingQuestions ?? []).toEqual([]);
      await agentShareModel.updateConfig(agentId, { demoCases: [] });
      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.demoCases).toEqual([]);
    });

    it('persists declined grant ids through unrelated patches', async () => {
      await agentShareModel.create(agentId);
      expect(
        (await agentShareModel.getByAgentId(agentId))?.shareConfig.declinedGrantIds,
      ).toBeUndefined();

      await agentShareModel.updateConfig(agentId, { declinedGrantIds: ['calculator'] });
      await agentShareModel.updateConfig(agentId, { toolGrants: [{ identifier: 'search' }] });

      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.declinedGrantIds).toEqual([
        'calculator',
      ]);
    });

    it('does not let another owner replace profile content', async () => {
      await agentShareModel.create(agentId);
      expect(
        await otherAgentShareModel.updateConfig(agentId, {
          demoCases: [{ prompt: 'Injected', description: '' }],
        }),
      ).toBeNull();
      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.demoCases).toEqual([]);
    });

    it('rejects unknown selected Works without partially saving the patch', async () => {
      await agentShareModel.create(agentId);
      await expect(
        agentShareModel.updateConfig(agentId, {
          demoCases: [{ prompt: 'Do not save', description: '' }],
          featuredWorkIds: ['missing-work'],
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.demoCases).toEqual([]);
    });

    it('normalizes a legacy null config to conservative defaults', async () => {
      const [legacyShare] = await serverDB.insert(agentShares).values({ agentId }).returning();

      const ownerShare = await agentShareModel.getByAgentId(agentId);
      const resolvedShare = await AgentShareModel.findByShareId(serverDB, legacyShare.id);

      expect(ownerShare?.shareConfig).toEqual({
        allowCreatorViewSessions: true,
        allowReadMemory: false,
        demoCases: [],
        deviceAccess: 'none',
        deviceAllowUserIds: [],
        featuredWorkIds: [],
        maxFileStorage: 512 * 1024 * 1024,
        maxMessagesPerVisitor: 100,
        monthlySpendLimit: 10,
        slug: undefined,
        tipsEnabled: true,
        toolGrants: [],
      });
      expect(resolvedShare?.shareConfig).toEqual(ownerShare?.shareConfig);
    });

    it('keeps tipping off once the owner turns it off', async () => {
      await agentShareModel.create(agentId);
      await agentShareModel.updateConfig(agentId, { tipsEnabled: false });

      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.tipsEnabled).toBe(false);
      await expect(
        AgentShareModel.readCurrentVisitorCaps(serverDB, agentId),
      ).resolves.toMatchObject({ tipsEnabled: false });
    });

    it('keeps the tip style the owner picks, absent until then', async () => {
      await agentShareModel.create(agentId);
      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.tipStyle).toBeUndefined();

      await agentShareModel.updateConfig(agentId, { tipStyle: 'formal' });

      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.tipStyle).toBe('formal');
    });

    it('reads grants saved before a tool was renamed under its current id', async () => {
      await agentShareModel.create(agentId);
      await agentShareModel.updateConfig(agentId, {
        declinedGrantIds: ['lobe-video-generation'],
        toolGrants: [{ identifier: 'lobe-calculator' }],
      });

      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig).toMatchObject({
        declinedGrantIds: ['builtin-video-generation'],
        toolGrants: [{ identifier: 'builtin-calculator' }],
      });
    });

    it('lets the creator read visitor conversations unless they said no or visitors pay', async () => {
      const share = await agentShareModel.create(agentId);
      // Nothing is stored until the creator decides, so a stored value is always their choice.
      const [stored] = await serverDB
        .select({ config: agentShares.shareConfig })
        .from(agentShares)
        .where(eq(agentShares.id, share!.id));
      expect(stored.config).not.toHaveProperty('allowCreatorViewSessions');

      const reads = async (config: AgentShareConfig) =>
        (await agentShareModel.updateConfig(agentId, config))?.shareConfig.allowCreatorViewSessions;
      expect(await reads({ billingMode: 'visitor' })).toBe(false);
      expect(await reads({ billingMode: 'owner' })).toBe(true);
      expect(await reads({ allowCreatorViewSessions: false })).toBe(false);
      expect(await reads({ allowCreatorViewSessions: true, billingMode: 'visitor' })).toBe(false);
    });

    it('reads and updates the complete config', async () => {
      await agentShareModel.create(agentId);
      const config: AgentShareConfig = {
        allowCreatorViewSessions: true,
        allowReadMemory: true,
        autoGrantAgentTools: true,
        deviceAccess: 'allowlist',
        deviceAllowUserIds: ['user_alice'],
        maxFileStorage: 256 * 1024 * 1024,
        maxMessagesPerVisitor: 40,
        monthlySpendLimit: 25,
        toolGrants: [{ identifier: 'search' }],
      };

      const updated = await agentShareModel.updateConfig(agentId, config);
      const readBack = await agentShareModel.getByAgentId(agentId);

      // The slug seeded from the agent's profile slug at `create` survives a
      // full config overwrite — it is owner-facing url state, not config. So
      // does the default-grant marker `create` set, which this config omits.
      const expected = {
        demoCases: [],
        featuredWorkIds: [],
        seedDefaultGrants: true,
        tipsEnabled: true,
        ...config,
        slug: 'shareable-agent',
      };
      expect(updated?.shareConfig).toEqual(expected);
      expect(readBack?.shareConfig).toEqual(expected);
    });

    it('atomically merges stale cross-context patches without losing sibling fields', async () => {
      await agentShareModel.create(agentId);

      await agentShareModel.updateConfig(agentId, {
        maxMessagesPerVisitor: 10,
        toolGrants: [{ identifier: 'search' }],
      });
      const updated = await agentShareModel.updateConfig(agentId, {
        allowCreatorViewSessions: true,
        maxFileStorage: 1024,
      });

      expect(updated?.shareConfig).toMatchObject({
        allowCreatorViewSessions: true,
        maxFileStorage: 1024,
        maxMessagesPerVisitor: 10,
        toolGrants: [{ identifier: 'search' }],
      });
    });

    it('overwrites the spend cap, and never accepts slug via updateConfig', async () => {
      await agentShareModel.create(agentId);
      await agentShareModel.updateConfig(agentId, { monthlySpendLimit: 25 });

      const updated = await agentShareModel.updateConfig(agentId, {
        allowCreatorViewSessions: true,
        monthlySpendLimit: 0,
        // smuggled past the type on purpose — must be stripped, not persisted
        ...({ slug: 'sneaky-slug' } as object),
      });

      // `0` is a real cap ("stop all visitor runs"), never a cleared one.
      expect(updated?.shareConfig.monthlySpendLimit).toBe(0);
      expect(updated?.shareConfig.allowCreatorViewSessions).toBe(true);
      // The seeded profile slug is untouched; the smuggled one never lands.
      expect(updated?.shareConfig.slug).toBe('shareable-agent');
      expect(await AgentShareModel.findBySlugOrId(serverDB, 'sneaky-slug')).toBeNull();
    });

    // `deleteByAgentId` is the hard-teardown path, deliberately NOT what the
    // disable flow uses (see the cycle test below).
    it('updates visibility and deletes only the share when explicitly requested', async () => {
      const created = await agentShareModel.create(agentId);
      await serverDB.insert(topics).values({
        agentId,
        id: 'agent-share-legacy-visitor-topic',
        senderId: otherUserId,
        userId,
      });

      const updated = await agentShareModel.updateVisibility(agentId, 'link');
      expect(updated?.visibility).toBe('link');

      const deleted = await agentShareModel.deleteByAgentId(agentId);
      expect(deleted?.id).toBe(created?.id);
      expect(await AgentShareModel.findByShareId(serverDB, created!.id)).toBeNull();
      expect(
        await serverDB
          .select()
          .from(topics)
          .where(eq(topics.id, 'agent-share-legacy-visitor-topic')),
      ).toHaveLength(1);
    });

    it('returns null for missing shares', async () => {
      expect(await agentShareModel.getByAgentId(agentId)).toBeNull();
      expect(await agentShareModel.updateConfig(agentId, { maxMessagesPerVisitor: 5 })).toBeNull();
      expect(await agentShareModel.updateVisibility(agentId, 'link')).toBeNull();
      expect(await agentShareModel.deleteByAgentId(agentId)).toBeNull();
    });

    it("does not read, update, or delete another user's share", async () => {
      const otherShare = await otherAgentShareModel.create(otherAgentId);

      expect(await agentShareModel.getByAgentId(otherAgentId)).toBeNull();
      expect(
        await agentShareModel.updateConfig(otherAgentId, { maxMessagesPerVisitor: 5 }),
      ).toBeNull();
      expect(await agentShareModel.updateVisibility(otherAgentId, 'link')).toBeNull();
      expect(await agentShareModel.deleteByAgentId(otherAgentId)).toBeNull();
      expect(await otherAgentShareModel.getByAgentId(otherAgentId)).toEqual(otherShare);
    });

    // Turning sharing off is a pause, not a revocation — `updateVisibility`,
    // never a delete — so the link (share id + custom slug) survives the cycle
    // and re-enabling republishes the very same url.
    it('keeps the share id and slug across a disable → re-enable cycle', async () => {
      const first = await agentShareModel.create(agentId, 'link');
      await agentShareModel.updateSlug(agentId, 'stable-link');

      const disabled = await agentShareModel.updateVisibility(agentId, 'private');
      expect(disabled?.id).toBe(first?.id);
      expect(disabled?.shareConfig.slug).toBe('stable-link');

      // `create` falls back to the existing row rather than inserting a new one.
      const recreated = await agentShareModel.create(agentId, 'link');
      const reEnabled = await agentShareModel.updateVisibility(agentId, 'link');

      expect(recreated?.id).toBe(first?.id);
      expect(reEnabled?.id).toBe(first?.id);
      expect(reEnabled?.shareConfig.slug).toBe('stable-link');
      expect(await AgentShareModel.findByShareId(serverDB, first!.id)).not.toBeNull();
      expect(await AgentShareModel.findBySlugOrId(serverDB, 'stable-link')).not.toBeNull();
    });
  });

  describe('updateSlug', () => {
    it('persists a valid custom slug', async () => {
      await agentShareModel.create(agentId);

      const updated = await agentShareModel.updateSlug(agentId, 'my-cool-bot');

      expect(updated?.shareConfig.slug).toBe('my-cool-bot');
      expect((await agentShareModel.getByAgentId(agentId))?.shareConfig.slug).toBe('my-cool-bot');
    });

    it('clears the custom slug with null', async () => {
      await agentShareModel.create(agentId);
      await agentShareModel.updateSlug(agentId, 'short-lived');

      const cleared = await agentShareModel.updateSlug(agentId, null);

      expect(cleared?.shareConfig.slug).toBeUndefined();
      expect(await AgentShareModel.findBySlugOrId(serverDB, 'short-lived')).toBeNull();
    });

    it.each([
      ['single char', 'a'],
      ['too short', 'ab'],
      ['uppercase', 'My-Bot'],
      ['leading hyphen', '-my-bot'],
      ['trailing hyphen', 'my-bot-'],
      ['underscore', 'my_bot'],
      ['uuid-shaped (unreachable: id lookup wins)', '01234567-89ab-4cde-8f01-23456789abcd'],
    ])('rejects an invalid slug (%s)', async (_label, slug) => {
      await agentShareModel.create(agentId);

      await expect(agentShareModel.updateSlug(agentId, slug)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    });

    it('rejects a reserved slug', async () => {
      await agentShareModel.create(agentId);

      await expect(agentShareModel.updateSlug(agentId, 'settings')).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    });

    it('rejects a slug already taken by another share', async () => {
      await agentShareModel.create(agentId);
      await otherAgentShareModel.create(otherAgentId);
      await agentShareModel.updateSlug(agentId, 'taken-slug');

      await expect(
        otherAgentShareModel.updateSlug(otherAgentId, 'taken-slug'),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    });

    it('allows re-setting the same slug on the same share', async () => {
      await agentShareModel.create(agentId);
      await agentShareModel.updateSlug(agentId, 'stable-slug');

      await expect(agentShareModel.updateSlug(agentId, 'stable-slug')).resolves.toMatchObject({
        shareConfig: { slug: 'stable-slug' },
      });
    });

    it('resolves to null (not a share) for missing, foreign, or workspace agents', async () => {
      // Ownership resolution runs through the same `withOwnedPersonalAgentLock`
      // helper `updateConfig`/`updateVisibility` use, so an unowned/missing
      // agent resolves to `null` here too — the router's `requireShare` is what
      // turns that into a `NOT_FOUND` for the caller.
      expect(await agentShareModel.updateSlug('missing-agent', 'foo-bar')).toBeNull();
      expect(await agentShareModel.updateSlug(otherAgentId, 'foo-bar')).toBeNull();
      expect(await agentShareModel.updateSlug(workspaceAgentId, 'foo-bar')).toBeNull();
    });
  });

  describe('findBySlugOrId', () => {
    it('resolves a share by its custom slug', async () => {
      const created = await agentShareModel.create(agentId, 'link');
      await agentShareModel.updateSlug(agentId, 'find-me');

      const share = await AgentShareModel.findBySlugOrId(serverDB, 'find-me');

      expect(share?.shareId).toBe(created!.id);
    });

    it('resolves a slug case-insensitively (stored slugs are lowercase)', async () => {
      const created = await agentShareModel.create(agentId, 'link');
      await agentShareModel.updateSlug(agentId, 'find-me');

      const share = await AgentShareModel.findBySlugOrId(serverDB, 'FIND-Me');

      expect(share?.shareId).toBe(created!.id);
    });

    it('resolves a share by its UUID id', async () => {
      const created = await agentShareModel.create(agentId, 'link');

      const share = await AgentShareModel.findBySlugOrId(serverDB, created!.id);

      expect(share?.shareId).toBe(created!.id);
    });

    it('resolves a share of any visibility (access check is the caller’s job)', async () => {
      const created = await agentShareModel.create(agentId, 'private');
      await agentShareModel.updateSlug(agentId, 'private-slug');

      const share = await AgentShareModel.findBySlugOrId(serverDB, 'private-slug');

      expect(share?.shareId).toBe(created!.id);
      expect(share?.visibility).toBe('private');
    });

    it('returns null for an unknown slug', async () => {
      expect(await AgentShareModel.findBySlugOrId(serverDB, 'no-such-slug')).toBeNull();
    });

    it('returns null for an unknown UUID', async () => {
      expect(
        await AgentShareModel.findBySlugOrId(serverDB, '00000000-0000-0000-0000-000000000000'),
      ).toBeNull();
    });
  });

  describe('public lookup', () => {
    it('returns the minimum public agent metadata', async () => {
      const created = await agentShareModel.create(agentId, 'link');

      const share = await AgentShareModel.findByShareId(serverDB, created!.id);

      expect(share).toMatchObject({
        agentBackgroundColor: '#000000',
        agentDescription: 'Shareable agent',
        agentId,
        agentName: 'Shareable Agent',
        agentPlugins: ['mcp-pinned', { identifier: 'builtin-calculator', mode: 'disabled' }],
        agentTitle: 'Shareable Agent Title',
        ownerId: userId,
        shareConfig: expect.objectContaining({ maxMessagesPerVisitor: 100 }),
        shareId: created!.id,
        visibility: 'link',
      });
    });

    it('resolves a workspace share with its billing scope', async () => {
      const created = await workspaceAgentShareModel.create(workspaceAgentId, 'link');

      expect(await AgentShareModel.findByShareId(serverDB, created.id)).toMatchObject({
        agentId: workspaceAgentId,
        ownerId: userId,
        shareId: created.id,
        workspaceId,
      });
    });

    it('hides a share and revokes its run when the agent is in the recycle bin', async () => {
      const share = await agentShareModel.create(agentId, 'link');
      await serverDB
        .update(agents)
        .set({ deletedAt: new Date(), isDeleted: true })
        .where(eq(agents.id, agentId));

      expect(await AgentShareModel.findByShareId(serverDB, share.id)).toBeNull();
      expect(await AgentShareModel.findBySlugOrId(serverDB, 'shareable-agent')).toBeNull();
      expect(await agentShareModel.getByAgentId(agentId)).toBeNull();
      expect(
        await AgentShareModel.isRunStillAuthorized(serverDB, { agentId, shareId: share.id }),
      ).toBe(false);
    });

    it('returns null for an unknown UUID', async () => {
      expect(
        await AgentShareModel.findByShareId(serverDB, '00000000-0000-0000-0000-000000000000'),
      ).toBeNull();
    });

    it('treats a malformed UUID as not found', async () => {
      expect(await AgentShareModel.findByShareId(serverDB, 'not-a-uuid')).toBeNull();
      await expect(
        AgentShareModel.findByShareIdWithAccessCheck(serverDB, 'not-a-uuid', userId),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('access checks', () => {
    it('allows the owner to access a private share', async () => {
      const created = await agentShareModel.create(agentId);

      const share = await AgentShareModel.findByShareIdWithAccessCheck(
        serverDB,
        created!.id,
        userId,
      );

      expect(share.shareId).toBe(created!.id);
    });

    // NOT_FOUND rather than FORBIDDEN so a stranger cannot tell a paused share
    // from a non-existent one.
    it('hides a private share from non-owners as NOT_FOUND', async () => {
      const created = await agentShareModel.create(agentId);

      await expect(
        AgentShareModel.findByShareIdWithAccessCheck(serverDB, created!.id, otherUserId),
      ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Share not found' });
    });

    // A card share admits its grantees in their Channels, never through the link page.
    it('hides a card share page from non-owners, grantees included', async () => {
      const created = await agentShareModel.create(agentId, 'card');
      await AgentShareModel.grant(serverDB, {
        issuedAt: new Date(),
        shareId: created!.id,
        source: { channelId: 'channel', messageId: 'message', type: 'card' },
        userId: otherUserId,
      });

      await expect(
        AgentShareModel.findByShareIdWithAccessCheck(serverDB, created!.id, otherUserId),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(
        (await AgentShareModel.findByShareIdWithAccessCheck(serverDB, created!.id, userId)).shareId,
      ).toBe(created!.id);
    });

    it('allows authenticated access to a link share', async () => {
      const created = await agentShareModel.create(agentId, 'link');

      const share = await AgentShareModel.findByShareIdWithAccessCheck(
        serverDB,
        created!.id,
        otherUserId,
      );

      expect(share.shareId).toBe(created!.id);
    });

    it('lets a signed-out viewer read a link share and nothing else', async () => {
      const link = await agentShareModel.create(agentId, 'link');
      const linkShare = await AgentShareModel.findByShareId(serverDB, link!.id);

      expect(() => AgentShareModel.assertShareAccess(linkShare!, undefined)).not.toThrow();
      // An empty viewer must never match the owner, even a row with no owner id.
      for (const visibility of ['private', 'card'] as const) {
        expect(() =>
          AgentShareModel.assertShareAccess({ ownerId: '', visibility }, undefined),
        ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      }
    });

    it('throws NOT_FOUND for an unknown UUID', async () => {
      await expect(
        AgentShareModel.findByShareIdWithAccessCheck(
          serverDB,
          '00000000-0000-0000-0000-000000000000',
          userId,
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('isRunStillAuthorized', () => {
    it('authorizes a live link share on a personal agent', async () => {
      const created = await agentShareModel.create(agentId, 'link');

      expect(
        await AgentShareModel.isRunStillAuthorized(serverDB, { agentId, shareId: created!.id }),
      ).toBe(true);
    });

    it('authorizes a live link share on a workspace agent', async () => {
      const created = await workspaceAgentShareModel.create(workspaceAgentId, 'link');

      expect(
        await AgentShareModel.isRunStillAuthorized(serverDB, {
          agentId: workspaceAgentId,
          shareId: created.id,
        }),
      ).toBe(true);
    });

    it('revokes once the share is paused or replaced', async () => {
      const created = await agentShareModel.create(agentId, 'link');

      await agentShareModel.updateVisibility(agentId, 'private');
      expect(
        await AgentShareModel.isRunStillAuthorized(serverDB, { agentId, shareId: created!.id }),
      ).toBe(false);

      await agentShareModel.updateVisibility(agentId, 'link');
      expect(
        await AgentShareModel.isRunStillAuthorized(serverDB, {
          agentId,
          shareId: '00000000-0000-0000-0000-000000000000',
        }),
      ).toBe(false);
    });
  });

  describe('readCurrentVisitorCaps', () => {
    it('reads fresh caps and the live shareId', async () => {
      const created = await agentShareModel.create(agentId);
      await agentShareModel.updateConfig(agentId, {
        maxMessagesPerVisitor: 3,
        monthlySpendLimit: 2.5,
      });

      await expect(AgentShareModel.readCurrentVisitorCaps(serverDB, agentId)).resolves.toEqual({
        maxMessagesPerVisitor: 3,
        monthlySpendLimit: 2.5,
        shareId: created!.id,
        tipsEnabled: true,
        workspaceId: null,
      });
    });

    it('ignores retired cap keys left in a stored config', async () => {
      await serverDB.insert(agentShares).values({
        agentId,
        shareConfig: { maxTopicsPerVisitor: 1, maxTurnsPerTopic: 1, showModelInfo: true } as never,
        visibility: 'link',
      });

      const caps = await AgentShareModel.readCurrentVisitorCaps(serverDB, agentId);
      expect(caps).toMatchObject({ maxMessagesPerVisitor: 100, monthlySpendLimit: 10 });
      expect(caps).not.toHaveProperty('maxTurnsPerTopic');
      const share = await agentShareModel.getByAgentId(agentId);
      expect(share?.shareConfig).not.toHaveProperty('maxTopicsPerVisitor');
      expect(share?.shareConfig).not.toHaveProperty('showModelInfo');
    });

    it('falls back to defaults and a null shareId when there is no share', async () => {
      await expect(AgentShareModel.readCurrentVisitorCaps(serverDB, agentId)).resolves.toEqual({
        maxMessagesPerVisitor: 100,
        monthlySpendLimit: 10,
        shareId: null,
        tipsEnabled: true,
        workspaceId: null,
      });
    });
  });

  describe('lockUploadAdmission', () => {
    // Counts only this share's upload lock: other test files run in parallel against the same
    // database and hold advisory locks of their own, so a database-wide count is flaky. A bigint
    // advisory key is stored as its high (`classid`) and low (`objid`) 32 bits.
    const heldUploadLocks = async (db: LobeChatDatabase, shareId: string) => {
      const { rows } = await db.execute(
        sql`SELECT count(*)::int AS held FROM pg_locks
          WHERE locktype = 'advisory' AND objsubid = 1
            AND ((classid::text::bigint << 32) | objid::text::bigint)
              = hashtext(${`agent_share_upload:${shareId}`})::bigint`,
      );
      return (rows[0] as { held: number }).held;
    };

    it('holds a transaction-scoped advisory lock that is released at commit', async () => {
      await serverDB.transaction(async (tx) => {
        await AgentShareModel.lockUploadAdmission(tx, 'share-lock-test');
        await expect(heldUploadLocks(tx, 'share-lock-test')).resolves.toBe(1);
        // Re-entrant within the same transaction: a retry does not deadlock.
        await AgentShareModel.lockUploadAdmission(tx, 'share-lock-test');
      });

      await expect(heldUploadLocks(serverDB, 'share-lock-test')).resolves.toBe(0);
    });
  });

  describe('incrementUserViewCount', () => {
    it('atomically records successful page views', async () => {
      const created = await agentShareModel.create(agentId);

      await Promise.all([
        AgentShareModel.incrementUserViewCount(serverDB, created!.id),
        AgentShareModel.incrementUserViewCount(serverDB, created!.id),
        AgentShareModel.incrementUserViewCount(serverDB, created!.id),
      ]);

      const [share] = await serverDB
        .select({ userViewCount: agentShares.userViewCount })
        .from(agentShares)
        .where(eq(agentShares.id, created!.id));
      expect(share.userViewCount).toBe(3);
    });
  });
});
