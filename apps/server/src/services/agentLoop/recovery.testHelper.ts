import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, users } from '@/database/schemas';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { bindRuntime } from './execution';
import { runtimeFixture } from './runtime.testHelper';
import { createAdmissionFixture, createTurnFixture } from './turnFixture';
import { TurnStore } from './turnStore';

export const db = await getTestDB();
const id = randomUUID().slice(0, 10);
export const userId = 'loop-' + id,
  agentId = 'agt_' + id,
  topicId = 'tpc_' + id;
export const deployment: LoopDeployment = {
  LOOP_DEPLOYMENT_ID: 'test-' + id,
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:18481',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:18482',
};
export const store = new TurnStore(db, deployment);
export const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  'msg_u_' + id,
  'msg_a_' + id,
);
export const fixture = createTurnFixture({ db, deployment, userId, store, send });
export const operation = async (turnId: string) =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, turnId)))[0];
export const expireQueue = (queue: string) => {
  for (const item of runtimeFixture.scheduled.values()) if (item.queue === queue) item.dueAtMs = 1n;
};

beforeEach(async () => {
  vi.clearAllMocks();
  bindRuntime(db, deployment);
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});
