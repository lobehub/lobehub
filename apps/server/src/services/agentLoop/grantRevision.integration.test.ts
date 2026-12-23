import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentModel } from '@/database/models/agent';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import { agentOperations, agents, users } from '@/database/schemas';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { claim, decide, register } from './actions';
import { records } from './execution';
import type { confirmGrants } from './execution/authorization';
import { readTool } from './execution/toolRequests';
import { sha256 } from './state';
import { deliverDecision } from './successor';
import { withLockedTurn } from './transaction';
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

// Only discovery itself is simulated. Authoritative row clocks, projection,
// approvals, refresh, the grant and the durable invalidation use PostgreSQL.
let catalog = ['a'];
let versionB = 'original';
vi.mock('../aiAgent/pipeline/toolDiscovery', () => ({
  discoverTools: async () => ({
    toolsResult: { enabledToolIds: [...catalog] },
    tools: catalog.map((name) => ({
      type: 'function',
      function: {
        name: name + '____write____mcp',
        parameters: { type: 'object' },
        description: name === 'b' ? versionB : undefined,
      },
    })),
    toolManifestMap: Object.fromEntries(
      catalog.map((name) => [
        name,
        {
          identifier: name,
          type: 'mcp',
          api: [{ name: 'write', humanIntervention: 'required' }],
        },
      ]),
    ),
    toolSourceMap: Object.fromEntries(catalog.map((name) => [name, 'mcp'])),
    toolExecutorMap: {},
  }),
}));
const db = await getTestDB();
const agentId = 'loop-grant-agent';
const userId = 'loop-grant-user';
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
  'tpc_loop_grant',
  'msg_loop_grant_user',
  'msg_loop_grant_reply',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });

beforeEach(async () => {
  catalog = ['a'];
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' }, plugins: catalog });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});
async function change(next: string[]) {
  catalog = next;
  await db.update(agents).set({ plugins: catalog }).where(eq(agents.id, agentId));
}

describe('grant revision', () => {
  it('isolates Lab and future-topic defaults from an active plan without masking real changes', async () => {
    const { turnId, acquired } = await fixture(false, { disableTools: false });
    const update = (newTopicHarness: 'legacy' | 'go-v1') =>
      new AgentModel(db, userId).updateConfig(agentId, { chatConfig: { newTopicHarness } });
    const sync = () =>
      store.sync(
        create(SyncRequestSchema, {
          turnId,
          epoch: acquired.epoch,
          lastApplied: 1n,
          historyRev: acquired.historyRev,
          workerId: 'worker',
          versions: acquired.plan?.versions,
        }),
      );
    await update('go-v1');
    await db
      .update(users)
      .set({ preference: { lab: { showHarnessSettings: false } } })
      .where(eq(users.id, userId));
    await Promise.all([update('legacy'), update('go-v1')]);
    await update('go-v1');
    expect((await sync()).plan).toBeUndefined();
    expect(
      (await db.select({ config: agents.chatConfig }).from(agents).where(eq(agents.id, agentId)))[0]
        .config?.newTopicHarness,
    ).toBe('go-v1');
    await change([]);
    await change(['a']);
    await update('legacy');
    await update('go-v1');
    const changed = await sync();
    expect(changed.plan?.tools[0].version).not.toBe(acquired.plan?.tools[0].version);
    expect(changed.plan?.tools[0].namespace).toBe('a');
    await db.delete(agents).where(eq(agents.id, agentId));
    expect(
      await db.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)),
    ).toHaveLength(0);
  });
  it('replays add, replace, remove and re-add against each fresh projection even after duplicate and stale syncs', async () => {
    const { turnId, acquired } = await fixture(false, { disableTools: false });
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
    const plans = [acquired.plan!];
    for (const [tools, description] of [
      [['a', 'b'], 'original'],
      [['a', 'b'], 'replacement'],
      [['b'], 'replacement'],
      [['b', 'a'], 'replacement'],
    ] as const) {
      versionB = description;
      await change([...tools]);
      const { plan } = await sync(plans.at(-1)!.versions);
      expect(plan?.tools.map((t) => t.namespace)).toEqual(tools);
      expect(plan?.tools.find((t) => t.namespace === 'b')?.description).toBe(description);
      expect((await sync(plan!.versions)).plan).toBeUndefined();
      expect((await sync()).plan?.versions).toEqual(plan!.versions);
      plans.push(plan!);
    }
    expect(plans.at(-1)?.tools[1].version).not.toBe(plans[0].tools[0].version);
    const rows = (await records(db, turnId).list<Parameters<typeof confirmGrants>[2]>('grant')).map(
      (r) => r.data,
    );
    expect(rows).toHaveLength(plans.length);
    const effective = new Map<string, string>();
    let previous: string | undefined;
    for (const plan of plans) {
      const row = rows.find((r) => r.previousRevision === previous)!;
      for (const change of row.changes) {
        if (change.source !== 'tool') continue;
        if (change.op === 'remove') effective.delete(change.key);
        else effective.set(change.key, change.version);
      }
      expect(effective).toEqual(
        new Map(
          plan.tools.map((t) => [
            JSON.stringify([t.target, t.namespace, t.apiName]),
            String(t.version),
          ]),
        ),
      );
      previous = row.revision;
    }
  });

  it.each(['pending', 'approved'])(
    'fences %s proposals after removal and identical reinstall between two syncs',
    async (status) => {
      const { turnId, acquired } = await fixture(false, {
        disableTools: false,
        userInterventionConfig: { approvalMode: 'manual' },
      });
      const tool = acquired.plan!.tools[0];
      expect(tool).toMatchObject({ namespace: 'a', approvalRequired: true });
      const argsDigest = Buffer.from(sha256('{}'), 'hex');
      const actionId = 'grant-action';
      const registration = create(RegisterRequestSchema, {
        turnId,
        epoch: acquired.epoch,
        registrationId: 'reg',
        versions: acquired.plan!.versions,
        proposals: [
          {
            actionId,
            originTurn: turnId,
            ownerTurn: turnId,
            iterationNo: 1,
            dispatchId: 'dispatch',
            target: tool.target,
            definitionVersion: tool.version,
            deadlineMs: BigInt(Date.now() + 120000),
            argsDigest,
            call: { id: 'call', name: tool.name, argumentsJson: '{}' },
          },
        ],
      });
      await withLockedTurn(db, deployment, turnId, (turn) => register(turn, registration));
      if (status === 'approved') {
        const decision = await withLockedTurn(db, deployment, turnId, (turn) =>
          decide(turn, actionId, { version: 1, commandId: 'approve', decision: 'approve' }, userId),
        );
        await deliverDecision(db, deployment, decision.eventId!);
      }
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
      const read = async () => {
        const { status, dispatchedAt } = (await readTool(db, turnId, actionId))!;
        return { status, dispatchedAt: dispatchedAt ?? null };
      };
      const model = new AgentModel(db, userId);
      for (const newTopicHarness of ['go-v1', 'legacy', 'go-v1'] as const) {
        await model.updateConfig(agentId, { chatConfig: { newTopicHarness } });
        expect((await sync()).plan).toBeUndefined();
        expect(await read()).toEqual({ status, dispatchedAt: null });
      }
      await new UserPersonaModel(db, userId).upsertPersona({ persona: 'style' });
      const instruction = await sync();
      expect(instruction.plan?.tools[0].version).toBe(tool.version);
      expect(await read()).toEqual({ status, dispatchedAt: null });
      await change([]);
      await change(['a']);
      const changed = await sync(instruction.plan?.versions);
      expect(changed.plan?.tools[0].version).not.toBe(tool.version);
      expect(await read()).toEqual({ status: 'expired', dispatchedAt: null });
      expect(changed.commands.filter((c) => c.kind === 'expire')).toHaveLength(1);
      expect((await sync(changed.plan?.versions)).plan).toBeUndefined();
      const old = await withLockedTurn(db, deployment, turnId, (turn) =>
        register(turn, registration),
      );
      expect(old.actions[0].status).toBe('expired');
      const claimed = withLockedTurn(db, deployment, turnId, (turn) =>
        claim(
          turn,
          deployment,
          create(ClaimRequestSchema, {
            turnId,
            epoch: acquired.epoch,
            actionId,
            claimId: 'claim',
            argsDigest,
            version: 2n,
            executor: tool.executor,
            target: tool.target,
          }),
        ),
      );
      // An approved call that was closed since is reported, not dispatched.
      if (status === 'approved')
        await expect(claimed).resolves.toMatchObject({
          action: { status: 'expired', version: 3n },
          alreadyDispatched: true,
          grant: '',
        });
      else await expect(claimed).rejects.toThrow();
      expect((await read()).dispatchedAt).toBeNull();
      const changes = (
        await records(db, turnId).list<Parameters<typeof confirmGrants>[2]>('grant')
      ).map((r) => r.data);
      expect(changes.flatMap((v) => v.changes)).toContainEqual(
        expect.objectContaining({ source: 'tool', op: 'replace' }),
      );
    },
  );
});
