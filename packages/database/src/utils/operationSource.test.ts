import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cases } from '../../../const/src/operationId/cases.json';
import { getTestDB } from '../core/getTestDB';
import { agentOperations, users } from '../schemas';
import { endsWithGoDigest, goOperation, legacyOperation } from './operationSource';

const userId = 'user_operation_source';
const db = await getTestDB();

describe('the engine of an operation, as the database tells it', () => {
  beforeAll(async () => {
    await db.insert(users).values({ id: userId });
    await db
      .insert(agentOperations)
      .values(cases.map(({ id }) => ({ id, status: 'running' as const, userId })));
  });
  afterAll(async () => {
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  });

  it('agrees with the samples of every other language', async () => {
    const rows = await db
      .select({ go: goOperation(), id: agentOperations.id, legacy: legacyOperation() })
      .from(agentOperations)
      .where(eq(agentOperations.userId, userId));
    const told = new Map(rows.map(({ id, ...engine }) => [id, engine]));
    expect(cases.map(({ id }) => ({ id, ...told.get(id) }))).toEqual(
      cases.map(({ go, id }) => ({ go, id, legacy: !go })),
    );
  });

  it('finds the turn of a command by the end of its ID', async () => {
    const digest = '3e73d6f8d0a4be63907da3a5c00312a1';
    const rows = await db
      .select({ id: agentOperations.id })
      .from(agentOperations)
      .where(endsWithGoDigest(digest));
    const ending = cases.filter(({ id }) => id.endsWith(`_go_${digest}`));
    expect(ending.length).toBeGreaterThan(1);
    expect(rows.map(({ id }) => id).sort()).toEqual(ending.map(({ id }) => id).sort());
  });
});
