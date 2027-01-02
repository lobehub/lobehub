// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import type { AgentItem } from '../../schemas';
import { agents, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const owner = 'lineage-owner';
const member = 'lineage-member';
let workspaceId = '';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: owner }, { id: member }]);
  const [ws] = await serverDB
    .insert(workspaces)
    .values({ name: 'lineage-ws', primaryOwnerId: owner, slug: 'lineage-ws' })
    .returning();
  workspaceId = ws.id;
});

afterEach(async () => {
  await serverDB.delete(users);
});

const readRow = async (id: string) =>
  (await serverDB.select().from(agents).where(eq(agents.id, id)))[0];

describe('agent creator', () => {
  const forged = {
    createdByAgentId: 'forged',
    createdByOperationId: 'forged',
    title: 'x',
  } as Partial<AgentItem>;

  it('records the creator passed by the server on create, batch create and duplicate', async () => {
    const model = new AgentModel(serverDB, owner);
    const creator = { agentId: 'agt_parent', operationId: 'op_1' };

    const created = await model.create({ title: 'a' }, creator);
    const [batched] = await model.batchCreate([{ title: 'b' }], creator);
    const copy = await model.duplicate(created.id, undefined, undefined, {
      agentId: 'agt_other',
    });

    for (const row of [created, batched])
      expect(row).toMatchObject({
        createdByAgentId: 'agt_parent',
        createdByOperationId: 'op_1',
      });
    // The copy belongs to whoever copied, not to the source's creator.
    expect(await readRow(copy!.agentId)).toMatchObject({
      createdByAgentId: 'agt_other',
      createdByOperationId: null,
    });
  });

  it('never takes the creator from a config, on create or update', async () => {
    const model = new AgentModel(serverDB, owner);

    const created = await model.create(forged);
    const [batched] = await model.batchCreate([forged]);
    await model.update(created.id, forged);
    await model.updateConfig(created.id, forged as any);

    expect((await readRow(created.id)).createdByAgentId).toBeNull();
    expect((await readRow(created.id)).createdByOperationId).toBeNull();
    expect(batched.createdByAgentId).toBeNull();
  });
});

describe('AgentModel.getLineage', () => {
  it('walks up to the agent a person created and lists the agents created below', async () => {
    const model = new AgentModel(serverDB, owner);
    const root = await model.create({ name: 'Root' });
    const middle = await model.create({ name: 'Middle' }, { agentId: root.id });
    const leaf = await model.create({ name: 'Leaf' }, { agentId: middle.id, operationId: 'op' });

    const ofLeaf = await model.getLineage(leaf.id);
    expect(ofLeaf?.ancestors.map((a) => a.name)).toEqual(['Middle', 'Root']);
    expect(ofLeaf?.agent).toMatchObject({ createdByOperationId: 'op', userId: owner });
    expect(ofLeaf?.children).toEqual([]);

    const ofRoot = await model.getLineage(root.id);
    expect(ofRoot?.ancestors).toEqual([]);
    expect(ofRoot?.children.map((a) => a.id)).toEqual([middle.id]);
  });

  it('keeps the id of a purged creator', async () => {
    const model = new AgentModel(serverDB, owner);
    const parent = await model.create({ name: 'Parent' });
    const child = await model.create({ name: 'Child' }, { agentId: parent.id });
    await serverDB.delete(agents).where(eq(agents.id, parent.id));

    expect((await model.getLineage(child.id))?.ancestors).toEqual([
      expect.objectContaining({ available: false, id: parent.id, name: null }),
    ]);
  });

  it("hides another member's private agent but walks past it", async () => {
    const owners = new AgentModel(serverDB, owner, workspaceId);
    const root = await owners.create({ name: 'Public root', visibility: 'public' });
    const secret = await owners.create(
      { name: 'Secret', visibility: 'private' },
      { agentId: root.id },
    );
    const shared = await owners.create(
      { name: 'Shared', visibility: 'public' },
      { agentId: secret.id },
    );
    await owners.create({ name: 'Hidden child', visibility: 'private' }, { agentId: shared.id });

    const members = new AgentModel(serverDB, member, workspaceId);
    const lineage = await members.getLineage(shared.id);

    expect(lineage?.ancestors).toEqual([
      expect.objectContaining({ available: false, id: secret.id, name: null }),
      expect.objectContaining({ available: true, id: root.id, name: 'Public root' }),
    ]);
    expect(lineage?.children).toEqual([]);
    await expect(members.getLineage(secret.id)).resolves.toBeNull();
  });
});
