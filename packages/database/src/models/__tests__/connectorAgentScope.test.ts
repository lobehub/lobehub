import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, userConnectors, userConnectorTools, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import {
  countAgentConnectorsAffected,
  rehomeAgentConnectorsForScopeTransfer,
} from '../../utils/agentConnectors';
import { ConnectorModel } from '../connector';
import { connectorAgentConfigScope } from '../connectorScope';
import { ConnectorToolModel } from '../connectorTool';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agentscope-user';
const otherUserId = 'agentscope-other-user';
const workspaceId = 'agentscope-workspace';
const agentA = 'agentscope-agent-a';
const agentB = 'agentscope-agent-b';

/** Insert a connector row directly so we can control (agentId, workspaceId, metadata) exactly. */
const insertConnector = async (row: {
  agentId?: string | null;
  credentials?: string | null;
  identifier: string;
  metadata?: Record<string, unknown> | null;
  name: string;
  userId?: string;
  workspaceId?: string | null;
}) => {
  const [created] = await serverDB
    .insert(userConnectors)
    .values({
      agentId: row.agentId ?? null,
      credentials: row.credentials ?? null,
      identifier: row.identifier,
      metadata: row.metadata ?? null,
      name: row.name,
      sourceType: 'custom',
      status: 'connected',
      userId: row.userId ?? userId,
      workspaceId: row.workspaceId ?? null,
    })
    .returning();
  return created;
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'WS', primaryOwnerId: userId, slug: 'agentscope-ws' });
  await serverDB.insert(agents).values([
    { id: agentA, userId },
    { id: agentB, userId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('ConnectorModel agent-scoped resolution', () => {
  it('keeps legacy eval rows and credentials out of normal Agent handovers', async () => {
    const owned = await insertConnector({
      agentId: agentA,
      identifier: 'eval-owned',
      name: 'Eval',
      credentials: 'encrypted-owned',
      metadata: { agentEval: { datasetId: 'dataset' } },
    });
    const mounted = await insertConnector({
      identifier: 'eval-mounted',
      name: 'Eval',
      credentials: 'encrypted-mounted',
      metadata: { agentEval: { datasetId: 'dataset' }, mountedByAgentId: agentA },
    });
    const ordinary = await insertConnector({
      agentId: agentA,
      identifier: 'ordinary',
      name: 'Ordinary',
      credentials: 'ordinary-auth',
    });
    expect(
      await countAgentConnectorsAffected(serverDB, {
        agentIds: [agentA],
        recipientId: otherUserId,
      }),
    ).toBe(1);
    await rehomeAgentConnectorsForScopeTransfer(serverDB, {
      agentIds: [agentA],
      targetUserId: otherUserId,
      targetWorkspaceId: workspaceId,
    });
    for (const row of [owned, mounted]) {
      const [stored] = await serverDB
        .select()
        .from(userConnectors)
        .where(eq(userConnectors.id, row.id));
      expect(stored).toEqual(row);
    }
    const [transferred] = await serverDB
      .select()
      .from(userConnectors)
      .where(eq(userConnectors.id, ordinary.id));
    expect(transferred).toMatchObject({ credentials: null, userId: otherUserId, workspaceId });
  });

  describe('resolveByIdentifiers (personal run)', () => {
    it('prefers the agent-owned row over the base personal row (Agent > Personal)', async () => {
      await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      const agentRow = await insertConnector({
        agentId: agentA,
        identifier: 'gmail',
        name: 'Agent Gmail',
      });

      const model = new ConnectorModel(serverDB, userId);
      const resolved = await model.resolveByIdentifiers(['gmail'], agentA);

      expect(resolved).toHaveLength(1);
      expect(resolved[0].id).toBe(agentRow.id);
      expect(resolved[0].name).toBe('Agent Gmail');
    });

    it('downgrades to the base personal row when the agent has no binding', async () => {
      const baseRow = await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });

      const model = new ConnectorModel(serverDB, userId);
      const resolved = await model.resolveByIdentifiers(['gmail'], agentA);

      expect(resolved).toHaveLength(1);
      expect(resolved[0].id).toBe(baseRow.id);
    });

    it('resolves the agent row even when no base row exists', async () => {
      const agentRow = await insertConnector({
        agentId: agentA,
        identifier: 'gmail',
        name: 'Agent Gmail',
      });

      const model = new ConnectorModel(serverDB, userId);
      const resolved = await model.resolveByIdentifiers(['gmail'], agentA);

      expect(resolved.map((r) => r.id)).toEqual([agentRow.id]);
    });

    it("never resolves another agent's connector", async () => {
      const baseRow = await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      await insertConnector({ agentId: agentB, identifier: 'gmail', name: 'Agent B Gmail' });

      const model = new ConnectorModel(serverDB, userId);
      // Running as agent A: agent B's row must be invisible → falls back to base.
      const resolved = await model.resolveByIdentifiers(['gmail'], agentA);

      expect(resolved).toHaveLength(1);
      expect(resolved[0].id).toBe(baseRow.id);
    });

    it('with no agentId resolves base rows only (agent rows excluded)', async () => {
      const baseRow = await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'Agent Gmail' });

      const model = new ConnectorModel(serverDB, userId);
      const resolved = await model.resolveByIdentifiers(['gmail']);

      expect(resolved).toHaveLength(1);
      expect(resolved[0].id).toBe(baseRow.id);
    });

    it('returns at most one row per identifier across a mixed batch', async () => {
      await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'Agent Gmail' });
      await insertConnector({ identifier: 'notion', name: 'Personal Notion' });

      const model = new ConnectorModel(serverDB, userId);
      const resolved = await model.resolveByIdentifiers(['gmail', 'notion'], agentA);

      const byId = Object.fromEntries(resolved.map((r) => [r.identifier, r.name]));
      expect(resolved).toHaveLength(2);
      expect(byId.gmail).toBe('Agent Gmail');
      expect(byId.notion).toBe('Personal Notion');
    });
  });

  describe('resolveByIdentifiers (workspace run)', () => {
    it('prefers the agent-workspace row over the base workspace row and never falls back to personal', async () => {
      // personal row (must NOT leak into a workspace run)
      await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      // workspace base row
      const wsRow = await insertConnector({
        identifier: 'gmail',
        name: 'Workspace Gmail',
        workspaceId,
      });
      // agent-workspace row
      const agentWsRow = await insertConnector({
        agentId: agentA,
        identifier: 'gmail',
        name: 'Agent WS Gmail',
        workspaceId,
      });

      const model = new ConnectorModel(serverDB, userId, workspaceId);

      expect((await model.resolveByIdentifiers(['gmail'], agentA))[0].id).toBe(agentWsRow.id);
      // no agent binding → workspace base, still not personal
      expect((await model.resolveByIdentifiers(['gmail']))[0].id).toBe(wsRow.id);
    });
  });

  describe('findScopedByIdentifier', () => {
    it('matches the exact scope and does not cross between agent and base', async () => {
      const baseRow = await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      const agentRow = await insertConnector({
        agentId: agentA,
        identifier: 'gmail',
        name: 'Agent Gmail',
      });

      const model = new ConnectorModel(serverDB, userId);

      expect((await model.findScopedByIdentifier('gmail'))?.id).toBe(baseRow.id);
      expect((await model.findScopedByIdentifier('gmail', agentA))?.id).toBe(agentRow.id);
      // agent B has no row for this identifier
      expect(await model.findScopedByIdentifier('gmail', agentB)).toBeNull();
    });
  });

  describe('resolveAll', () => {
    it('dedupes by identifier with the agent row winning', async () => {
      await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'Agent Gmail' });
      await insertConnector({ identifier: 'notion', name: 'Personal Notion' });

      const model = new ConnectorModel(serverDB, userId);
      const all = await model.resolveAll(agentA);

      const byIdentifier = Object.fromEntries(all.map((r) => [r.identifier, r.name]));
      expect(all).toHaveLength(2);
      expect(byIdentifier.gmail).toBe('Agent Gmail');
      expect(byIdentifier.notion).toBe('Personal Notion');
    });

    it('resolveToolSets skips the excluded identifiers', async () => {
      await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'Agent Gmail' });
      await insertConnector({ identifier: 'notion', name: 'Personal Notion' });

      const model = new ConnectorModel(serverDB, userId);
      const optedOut = await model.resolveToolSets(agentA, undefined, undefined, ['gmail']);
      expect(optedOut.map((r) => r.identifier)).toEqual(['notion']);
    });
  });

  describe('queryByAgent', () => {
    it('returns only the given agent rows and excludes base + other-agent rows', async () => {
      await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      const aRow = await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'A Gmail' });
      await insertConnector({ agentId: agentB, identifier: 'gmail', name: 'B Gmail' });

      const model = new ConnectorModel(serverDB, userId);
      const rows = await model.queryByAgent(agentA);

      expect(rows.map((r) => r.id)).toEqual([aRow.id]);
    });
  });

  describe('base query excludes agent rows', () => {
    it('query() and queryByIdentifiers() return base rows only', async () => {
      await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'Agent Gmail' });

      const model = new ConnectorModel(serverDB, userId);

      const listed = await model.query();
      expect(listed.every((r) => r.agentId === null)).toBe(true);
      expect(listed).toHaveLength(1);

      const byId = await model.queryByIdentifiers(['gmail']);
      expect(byId).toHaveLength(1);
      expect(byId[0].agentId).toBeNull();
    });
  });

  describe('copyToAgent', () => {
    it('clones a user connector into an agent-owned row, copying the credentials ciphertext verbatim and leaving the source intact', async () => {
      const source = await insertConnector({
        credentials: 'enc:cipher-blob',
        identifier: 'gmail',
        name: 'Personal Gmail',
      });

      const model = new ConnectorModel(serverDB, userId);
      const copy = await model.copyToAgent(source.id, agentA);

      expect(copy).not.toBeNull();
      expect(copy!.id).not.toBe(source.id);
      expect(copy!.agentId).toBe(agentA);
      expect(copy!.identifier).toBe('gmail');
      expect(copy!.credentials).toBe('enc:cipher-blob'); // ciphertext copied as-is
      // source row is untouched
      const stillBase = await model.findScopedByIdentifier('gmail');
      expect(stillBase?.id).toBe(source.id);
    });

    it('clones the connector tools onto the copy, leaving the source tools intact', async () => {
      const source = await insertConnector({ identifier: 'gmail', name: 'Personal Gmail' });
      await serverDB.insert(userConnectorTools).values({
        crudType: 'read',
        permission: 'auto',
        toolName: 'GMAIL_SEND_EMAIL',
        userConnectorId: source.id,
        userId,
      });

      const model = new ConnectorModel(serverDB, userId);
      const copy = await model.copyToAgent(source.id, agentA);

      const copiedTools = await serverDB
        .select()
        .from(userConnectorTools)
        .where(eq(userConnectorTools.userConnectorId, copy!.id));
      expect(copiedTools.map((t) => t.toolName)).toEqual(['GMAIL_SEND_EMAIL']);

      const sourceTools = await serverDB
        .select()
        .from(userConnectorTools)
        .where(eq(userConnectorTools.userConnectorId, source.id));
      expect(sourceTools).toHaveLength(1);
    });

    it('refreshes an agent copy independently and keeps missing permission rows out of later copies', async () => {
      const source = await insertConnector({ identifier: 'fixture', name: 'Fixture' });
      const tools = new ConnectorToolModel(serverDB, userId);
      const model = new ConnectorModel(serverDB, userId);
      await tools.upsertMany(source.id, [
        { toolName: 'old', crudType: 'read', defaultPermission: 'needs_approval' },
      ]);
      const copy = await model.copyToAgent(source.id, agentA);
      await tools.replaceCatalog(source.id, []);
      expect((await tools.queryByConnector(copy!.id)).map((tool) => tool.toolName)).toEqual([
        'old',
      ]);
      const laterCopy = await model.copyToAgent(source.id, agentB);
      expect(await tools.queryByConnector(laterCopy!.id)).toEqual([]);
      await tools.replaceCatalog(copy!.id, [{ toolName: 'new', crudType: 'read' }]);
      expect((await tools.queryByConnector(copy!.id)).map((tool) => tool.toolName)).toEqual([
        'new',
      ]);
      expect(await tools.queryByConnector(source.id)).toEqual([]);
    });

    it('drops a mount lock from the copied metadata', async () => {
      const source = await insertConnector({
        identifier: 'gmail',
        metadata: { avatar: '📧', mountedByAgentId: agentB },
        name: 'Personal Gmail',
      });

      const model = new ConnectorModel(serverDB, userId);
      const copy = await model.copyToAgent(source.id, agentA);

      expect(copy!.metadata?.mountedByAgentId).toBeUndefined();
      expect(copy!.metadata?.avatar).toBe('📧');
    });
  });

  describe('mount (reference + lock)', () => {
    it('a base row mounted by an agent resolves for that agent but is locked away from others', async () => {
      const mounted = await insertConnector({
        identifier: 'gmail',
        metadata: { mountedByAgentId: agentA },
        name: 'Personal Gmail',
      });

      const model = new ConnectorModel(serverDB, userId);

      // Agent A (the mounter) resolves it.
      expect((await model.resolveByIdentifiers(['gmail'], agentA))[0]?.id).toBe(mounted.id);
      // Agent B is locked out — the only row is mounted by A, no free fallback.
      expect(await model.resolveByIdentifiers(['gmail'], agentB)).toHaveLength(0);
      // Non-agent base resolution also excludes a mounted row.
      expect(await model.resolveByIdentifiers(['gmail'])).toHaveLength(0);
    });

    it('prefers an agent-owned row over a mount, and a mount over a free base row', async () => {
      await insertConnector({ identifier: 'gmail', name: 'Free base' });
      await insertConnector({
        identifier: 'notion',
        metadata: { mountedByAgentId: agentA },
        name: 'Mounted Notion',
      });
      const owned = await insertConnector({
        agentId: agentA,
        identifier: 'gmail',
        name: 'Agent-owned Gmail',
      });

      const model = new ConnectorModel(serverDB, userId);
      const resolved = await model.resolveByIdentifiers(['gmail', 'notion'], agentA);
      const byIdentifier = Object.fromEntries(resolved.map((r) => [r.identifier, r]));

      expect(byIdentifier.gmail.id).toBe(owned.id); // owned > free base
      expect(byIdentifier.notion.name).toBe('Mounted Notion'); // mount resolves
    });

    it('queryByAgent returns agent-owned AND mounted rows', async () => {
      const owned = await insertConnector({
        agentId: agentA,
        identifier: 'gmail',
        name: 'Owned',
      });
      const mounted = await insertConnector({
        identifier: 'notion',
        metadata: { mountedByAgentId: agentA },
        name: 'Mounted',
      });
      await insertConnector({ identifier: 'slack', name: 'Free base' }); // excluded

      const model = new ConnectorModel(serverDB, userId);
      const rows = await model.queryByAgent(agentA);

      expect(rows.map((r) => r.id).sort()).toEqual([owned.id, mounted.id].sort());
    });
  });
});

// The agent-binding mutations (bindAgent / copyToAgent / mountToAgent) load the
// target connector via `findById` before attaching it, and rely on its scoped
// `ownership()` filter to reject cross-scope rows — that is what enforces
// "workspace agent ⇒ workspace-only tools, personal agent ⇒ personal-only"
//. These lock that filter so a future refactor can't silently let
// a personal connector be bound to a workspace agent (or vice versa).
describe('ConnectorModel scope isolation (workspace vs personal)', () => {
  it('a workspace-scoped model cannot findById a personal connector', async () => {
    const personal = await insertConnector({
      identifier: 'gmail',
      name: 'Personal',
      workspaceId: null,
    });

    const wsModel = new ConnectorModel(serverDB, userId, workspaceId);
    expect(await wsModel.findById(personal.id)).toBeNull();
  });

  it('a personal-scoped model cannot findById a workspace connector', async () => {
    const wsConnector = await insertConnector({
      identifier: 'gmail',
      name: 'Workspace',
      workspaceId,
    });

    const personalModel = new ConnectorModel(serverDB, userId);
    expect(await personalModel.findById(wsConnector.id)).toBeNull();
  });

  it('findById resolves a same-scope row (control)', async () => {
    const personal = await insertConnector({
      identifier: 'gmail',
      name: 'Personal',
      workspaceId: null,
    });
    const wsConnector = await insertConnector({ identifier: 'notion', name: 'WS', workspaceId });

    const personalModel = new ConnectorModel(serverDB, userId);
    const wsModel = new ConnectorModel(serverDB, userId, workspaceId);

    expect((await personalModel.findById(personal.id))?.id).toBe(personal.id);
    expect((await wsModel.findById(wsConnector.id))?.id).toBe(wsConnector.id);
  });
});

// `queryAllAgentScoped` powers the unified connector-settings page:
// it lists every agent-OWNED connector across all agents in one scope, and must
// stay scope-correct (no personal↔workspace leak — the invariant).
describe('ConnectorModel.queryAllAgentScoped', () => {
  it('returns agent-owned rows across all agents and excludes base rows', async () => {
    const ownedA = await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'A' });
    const ownedB = await insertConnector({ agentId: agentB, identifier: 'slack', name: 'B' });
    // base (agent_id NULL) row must NOT appear
    await insertConnector({ identifier: 'notion', name: 'Base' });

    const model = new ConnectorModel(serverDB, userId);
    const rows = await model.queryAllAgentScoped();

    expect(rows.map((r) => r.id).sort()).toEqual([ownedA.id, ownedB.id].sort());
    expect(rows.every((r) => r.agentId !== null)).toBe(true);
  });

  it('is scope-isolated: a personal-scoped model excludes workspace agent rows', async () => {
    await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'WS-owned', workspaceId });
    const personalOwned = await insertConnector({
      agentId: agentB,
      identifier: 'slack',
      name: 'Personal-owned',
      workspaceId: null,
    });

    const personalModel = new ConnectorModel(serverDB, userId);
    const rows = await personalModel.queryAllAgentScoped();

    expect(rows.map((r) => r.id)).toEqual([personalOwned.id]);
  });

  it('is scope-isolated: a workspace-scoped model excludes personal agent rows', async () => {
    const wsOwned = await insertConnector({
      agentId: agentA,
      identifier: 'gmail',
      name: 'WS-owned',
      workspaceId,
    });
    await insertConnector({
      agentId: agentB,
      identifier: 'slack',
      name: 'Personal-owned',
      workspaceId: null,
    });

    const wsModel = new ConnectorModel(serverDB, userId, workspaceId);
    const rows = await wsModel.queryAllAgentScoped();

    expect(rows.map((r) => r.id)).toEqual([wsOwned.id]);
  });
});

describe('connectorAgentConfigScope', () => {
  it('keeps a personal Agent to the caller own rows outside a workspace', async () => {
    const mine = await insertConnector({ agentId: agentA, identifier: 'gmail', name: 'Mine' });
    await insertConnector({ identifier: 'slack', name: 'Theirs', userId: otherUserId });

    const rows = await serverDB
      .select({ id: userConnectors.id })
      .from(userConnectors)
      .where(connectorAgentConfigScope(serverDB, { userId }, agentA));

    expect(rows.map((row) => row.id)).toEqual([mine.id]);
  });

  it('keeps another member private row out of a workspace Agent config', async () => {
    const shared = await insertConnector({
      agentId: agentA,
      identifier: 'gmail',
      name: 'Shared',
      workspaceId,
    });
    const [privateRow] = await serverDB
      .insert(userConnectors)
      .values({
        agentId: agentB,
        identifier: 'slack',
        name: 'Private',
        sourceType: 'custom',
        status: 'connected',
        userId: otherUserId,
        visibility: 'private',
        workspaceId,
      })
      .returning();

    const rows = await serverDB
      .select({ id: userConnectors.id })
      .from(userConnectors)
      .where(connectorAgentConfigScope(serverDB, { userId, workspaceId }, agentA));

    expect(rows.map((row) => row.id)).toEqual([shared.id]);
    expect(rows.map((row) => row.id)).not.toContain(privateRow.id);
  });
});
