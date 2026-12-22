// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, users } from '../../schemas';
import { AgentOperationModel } from '../agentOperation';

const db = await getTestDB();
const owner = 'append-metadata-owner';
const other = 'append-metadata-other';

beforeAll(async () => {
  await db.insert(users).values([{ id: owner }, { id: other }]);
});
afterAll(async () => {
  await db.delete(agentOperations).where(inArray(agentOperations.userId, [owner, other]));
  await db.delete(users).where(inArray(users.id, [owner, other]));
});

describe('appendMetadataItem', () => {
  it('appends to a metadata array without dropping a concurrent entry or another key', async () => {
    const model = new AgentOperationModel(db, owner);
    const operationId = 'append-metadata-concurrent';
    await model.recordStart({ operationId });
    await db
      .update(agentOperations)
      .set({ metadata: { existing: 1 } })
      .where(eq(agentOperations.id, operationId));

    expect(
      await Promise.all([
        model.appendMetadataItem(operationId, 'grants', { key: 'a' }),
        model.appendMetadataItem(operationId, 'grants', { key: 'b' }),
      ]),
    ).toEqual([true, true]);

    const metadata = (await model.findById(operationId))!.metadata as {
      existing: number;
      grants: { key: string }[];
    };
    expect(metadata.existing).toBe(1);
    expect(metadata.grants.map((grant) => grant.key).sort()).toEqual(['a', 'b']);
  });

  it('starts the array when the run has no metadata and leaves a foreign run untouched', async () => {
    const model = new AgentOperationModel(db, owner);
    const operationId = 'append-metadata-empty';
    await model.recordStart({ operationId });

    expect(
      await new AgentOperationModel(db, other).appendMetadataItem(operationId, 'grants', {
        key: 'foreign',
      }),
    ).toBe(false);
    expect(await model.appendMetadataItem(operationId, 'grants', { key: 'a' })).toBe(true);
    expect((await model.findById(operationId))!.metadata).toMatchObject({
      grants: [{ key: 'a' }],
    });
  });
});
