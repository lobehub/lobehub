import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { DocumentLoadPosition, DocumentLoadRule, PolicyLoad } from '@lobechat/agent-templates';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { agentOperations, agents, users } from '@/database/schemas';
import { appEnv } from '@/envs/app';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { routeInstructions } from './environment';
import { records } from './execution';
import { readTurnHistory } from './planProjection';
import { PlanChanged } from './sources';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'switch.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const links = [routeInstructions(appEnv.APP_URL)].filter(Boolean);
const userId = 'loop-material-refresh-user',
  agentId = 'loop-material-refresh-agent';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  'tpc_loop_refresh',
  'msg_loop_refresh_user',
  'msg_loop_refresh_reply',
  { systemRole: 'role\n\nrun-only-rule' },
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' }, systemRole: 'role' });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

it('refreshes trusted rules at their original layer and fences a revoked progressive document', async () => {
  const docs = new AgentDocumentModel(db, userId);
  const always = { templateId: 'claw', policyLoad: PolicyLoad.ALWAYS };
  const identity = await docs.create(agentId, 'IDENTITY.md', 'identity-v4', always);
  const policy = await docs.create(agentId, 'AGENTS.md', 'obsolete-rule', always);
  const catalog = await docs.create(agentId, 'guide.md', 'private-guide', {
    policyLoad: PolicyLoad.PROGRESSIVE,
  });
  const { turnId, acquired, request } = await fixture(false, { instructions: 'run-only-rule' });
  const sync = (versions = acquired.plan?.versions) =>
    store.sync(
      create(SyncRequestSchema, {
        turnId,
        epoch: acquired.epoch,
        lastApplied: 1n,
        historyRev: acquired.historyRev,
        workerId: 'worker',
        versions,
      }),
    );
  const initial = acquired.plan!;
  // The stored prompt always belongs to the plan returned last.
  const texts = async (plan: typeof initial) =>
    [
      ...plan.materials.map((m) => m.text),
      ...(await readTurnHistory(db, turnId))!.messages.map((m) => m.content),
    ].join('\n');
  expect(initial.materials.map((m) => [m.kind, m.origin])).toEqual([['system', 'messages-engine']]);
  expect(await texts(initial)).toContain('obsolete-rule');
  expect(await texts(initial)).toContain('identity-v4');
  expect(await texts(initial)).toContain(catalog.id);
  expect(await texts(initial)).not.toContain('private-guide');
  await docs.update(identity.id, { content: 'identity-v5' });
  await expect(store.dispatch(request)).rejects.toBeInstanceOf(PlanChanged);
  const second = (await sync()).plan!;
  expect((await texts(second)).match(/identity-v5/g)).toHaveLength(1);
  expect(await texts(second)).not.toContain('identity-v4');
  expect(await texts(second)).toContain('obsolete-rule');
  const extra = await docs.create(agentId, 'changes.md', 'private-extra', {
    policyLoad: PolicyLoad.PROGRESSIVE,
  });
  const third = (await sync(second.versions)).plan!;
  expect((await texts(third)).split(extra.id).slice(1)).toHaveLength(1);
  expect(await texts(third)).not.toContain('private-extra');
  expect((await sync(third.versions)).plan).toBeUndefined();
  await docs.delete(policy.id);
  await docs.delete(catalog.id);
  await expect(store.dispatch({ ...request, plan: third })).rejects.toBeInstanceOf(PlanChanged);
  const last = (await sync(third.versions)).plan!;
  expect(await texts(last)).not.toMatch(
    /identity-v4|obsolete-rule|\bguide\b|private-extra|private-guide/,
  );
  expect((await texts(last)).match(/run-only-rule/g)).toHaveLength(1);
  expect(await texts(last)).toContain(extra.id);
  expect(await texts(last)).not.toContain(catalog.id);
  for (const link of links) expect(await texts(last)).toContain(link);
  const revisions = (await records(db, turnId).list('grant')).map((row) => row.data);
  expect(revisions).toHaveLength(4);
  expect(JSON.stringify(revisions)).not.toMatch(
    /identity-v4|obsolete-rule|\bguide\b|private-extra|private-guide/,
  );
  await store.dispatch({ ...request, plan: last });
});

it('retains engine-selected document positions and user-message keyword conditions', async () => {
  const docs = new AgentDocumentModel(db, userId);
  const always = { templateId: 'claw', policyLoad: PolicyLoad.ALWAYS };
  await docs.create(agentId, 'SOUL.md', 'soul', always);
  await docs.create(agentId, 'IDENTITY.md', 'identity', always);
  await docs.create(agentId, 'AGENTS.md', 'agency', always);
  await docs.create(agentId, 'BOOTSTRAP.md', 'bootstrap', always);
  await docs.create(agentId, 'TOOLS.md', 'unregistered', {
    ...always,
    loadPosition: DocumentLoadPosition.BEFORE_SYSTEM,
  });
  await docs.create(agentId, 'manual.md', 'do not inject', {
    ...always,
    loadPosition: DocumentLoadPosition.MANUAL,
  });
  await docs.create(agentId, 'conditional.md', 'wrong keyword', {
    ...always,
    loadRules: { rule: DocumentLoadRule.BY_KEYWORDS, keywords: ['unmatched'] },
  });
  await docs.create(agentId, 'active.md', 'right keyword', {
    ...always,
    loadRules: { rule: DocumentLoadRule.BY_KEYWORDS, keywords: ['input'] },
  });
  const { acquired, turnId } = await fixture(false, { instructions: 'run-only-rule' });
  const system = acquired.plan!.materials.map((m) => m.text).join('\n');
  expect(system).toContain('unregistered\n\nrole\n\nrun-only-rule');
  const { messages: insertions } = (await readTurnHistory(db, turnId))!;
  const documents = insertions.find((m) =>
    m.content.includes('source="AgentDocumentContextInjector"'),
  );
  expect(documents?.role).toBe('user');
  for (const content of ['bootstrap', 'agency', 'identity', 'soul', 'right keyword'])
    expect(documents?.content).toContain(content);
  expect([system, ...insertions.map((m) => m.content)].join('\n')).not.toMatch(
    /do not inject|wrong keyword/,
  );
});
