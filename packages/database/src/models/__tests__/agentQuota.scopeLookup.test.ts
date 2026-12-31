// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentProviderAccounts, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentProviderAccountModel } from '../agentQuota';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-quota-scope-user';
const teammateId = 'agent-quota-scope-teammate';
const workspaceId = 'agent-quota-scope-workspace';
const otherWorkspaceId = 'agent-quota-scope-other-workspace';
/** A well-formed uuid that matches no row (uuid columns reject non-uuid text). */
const missingId = '00000000-0000-4000-8000-000000000000';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: teammateId }]);
  await serverDB.insert(workspaces).values([
    { id: workspaceId, name: 'Scope Lookup', primaryOwnerId: userId, slug: workspaceId },
    {
      id: otherWorkspaceId,
      name: 'Other Scope',
      primaryOwnerId: userId,
      slug: otherWorkspaceId,
    },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentProviderAccountModel scope-wide read-only lookups', () => {
  it('findInScopeById reaches a teammate private row that findById hides, and stays in scope', async () => {
    const teammate = new AgentProviderAccountModel(serverDB, teammateId, workspaceId);
    const privateRow = (await teammate.upsertByIdentity('claude-code', {
      externalAccountId: 'ext-scope-private',
    }))!;
    expect(privateRow.visibility).toBe('private');

    const mine = new AgentProviderAccountModel(serverDB, userId, workspaceId);
    // The member-facing lookup only covers public rows and the caller's own.
    expect(await mine.findById(privateRow.id)).toBeNull();

    const found = await mine.findInScopeById(privateRow.id);
    expect(found?.id).toBe(privateRow.id);
    expect(found?.externalAccountId).toBe('ext-scope-private');
    expect(found && 'credentials' in found).toBe(false);

    // unknown id
    expect(await mine.findInScopeById(missingId)).toBeNull();

    // another workspace, and the personal scope, stay out of reach
    const otherWorkspace = new AgentProviderAccountModel(serverDB, userId, otherWorkspaceId);
    const elsewhere = await otherWorkspace.create({
      credentialMode: 'referenced',
      externalAccountId: 'ext-scope-elsewhere',
      provider: 'claude-code',
    });
    expect(await mine.findInScopeById(elsewhere.id)).toBeNull();
    expect(
      await new AgentProviderAccountModel(serverDB, userId).findInScopeById(privateRow.id),
    ).toBeNull();
  });

  it('findInScopeByExternalId resolves a teammate private row by provider identity', async () => {
    const teammate = new AgentProviderAccountModel(serverDB, teammateId, workspaceId);
    const privateRow = (await teammate.upsertByIdentity('claude-code', {
      externalAccountId: 'ext-scope-identity',
    }))!;

    const mine = new AgentProviderAccountModel(serverDB, userId, workspaceId);
    // The member-facing lookup cannot see another member's private row.
    expect(await mine.findByExternalId('claude-code', 'ext-scope-identity')).toBeNull();

    const found = await mine.findInScopeByExternalId('claude-code', 'ext-scope-identity');
    expect(found?.id).toBe(privateRow.id);
    expect(found && 'credentials' in found).toBe(false);

    // the provider is part of the identity, and an unknown identity resolves to null
    expect(await mine.findInScopeByExternalId('codex', 'ext-scope-identity')).toBeNull();
    expect(await mine.findInScopeByExternalId('claude-code', 'ext-scope-unknown')).toBeNull();

    // a row of another workspace is outside this scope
    const otherWorkspace = new AgentProviderAccountModel(serverDB, userId, otherWorkspaceId);
    await otherWorkspace.upsertByIdentity('claude-code', {
      externalAccountId: 'ext-scope-elsewhere',
    });
    expect(await mine.findInScopeByExternalId('claude-code', 'ext-scope-elsewhere')).toBeNull();
  });

  it('listInScopeByIds returns only the requested ids of the scope, newest first', async () => {
    const teammate = new AgentProviderAccountModel(serverDB, teammateId, workspaceId);
    const shared = (await teammate.upsertByIdentity('claude-code', {
      externalAccountId: 'ext-scope-list-1',
    }))!;

    const mine = new AgentProviderAccountModel(serverDB, userId, workspaceId);
    const own = await mine.create({
      credentialMode: 'referenced',
      externalAccountId: 'ext-scope-list-2',
      provider: 'codex',
    });

    const otherWorkspace = new AgentProviderAccountModel(serverDB, userId, otherWorkspaceId);
    const elsewhere = await otherWorkspace.create({
      credentialMode: 'referenced',
      externalAccountId: 'ext-scope-list-3',
      provider: 'claude-code',
    });

    expect(await mine.listInScopeByIds([])).toEqual([]);

    await serverDB
      .update(agentProviderAccounts)
      .set({ updatedAt: new Date('2027-01-01T00:00:00.000Z') })
      .where(eq(agentProviderAccounts.id, shared.id));
    await serverDB
      .update(agentProviderAccounts)
      .set({ updatedAt: new Date('2027-01-02T00:00:00.000Z') })
      .where(eq(agentProviderAccounts.id, own.id));

    const rows = await mine.listInScopeByIds([shared.id, own.id, elsewhere.id, missingId]);
    expect(rows.map((row) => row.id)).toEqual([own.id, shared.id]);
    expect(rows.every((row) => !('credentials' in row))).toBe(true);

    // the personal scope shares none of the workspace rows
    expect(
      await new AgentProviderAccountModel(serverDB, userId).listInScopeByIds([shared.id, own.id]),
    ).toEqual([]);
  });
});
