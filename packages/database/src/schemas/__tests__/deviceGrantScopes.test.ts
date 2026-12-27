// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { assertDeviceGrantTarget, DeviceExecGrantModel } from '../../models/deviceExecGrant';
import {
  agents,
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  deviceExecGrants,
  users,
  workspaces,
} from '..';

const db = await getTestDB();
const ownerId = 'grant-scope-owner';
const granteeId = 'grant-scope-grantee';
const workspaceId = 'grant-scope-ws';

/** Two Agents in one Channel and a message from the grantee waiting on the first. */
const seed = async () => {
  const [coder, other] = await db
    .insert(agents)
    .values([
      { userId: granteeId, workspaceId },
      { userId: granteeId, workspaceId },
    ])
    .returning();
  const [channel] = await db
    .insert(channels)
    .values({ title: 'Team', userId: ownerId, workspaceId })
    .returning();
  const [person] = await db
    .insert(channelMembers)
    .values({ actorType: 'user', channelId: channel.id, role: 'member', userId: granteeId })
    .returning();
  const [member] = await db
    .insert(channelMembers)
    .values({
      actorType: 'agent',
      agentId: coder.id,
      channelId: channel.id,
      config: { deviceId: 'mac-1', deviceOwnerId: ownerId, workingDirectory: '/repo' },
      name: 'Coder',
    })
    .returning();
  const [message] = await db
    .insert(channelMessages)
    .values({
      channelId: channel.id,
      content: 'build it',
      requestKey: 'request-1',
      routingStatus: 'directed',
      sequence: 1,
      userId: granteeId,
    })
    .returning();
  const [job] = await db
    .insert(channelJobs)
    .values({
      channelId: channel.id,
      memberId: member.id,
      messageId: message.id,
      requesterMemberId: person.id,
    })
    .returning();
  return { channel, coder, job, other };
};

let fixture: Awaited<ReturnType<typeof seed>>;

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values([{ id: ownerId }, { id: granteeId }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'WS', primaryOwnerId: ownerId, slug: workspaceId });
  fixture = await seed();
});
afterEach(async () => {
  await db.delete(users);
});

/** Drizzle wraps the driver error; the constraint is named on its cause. */
const violates = async (query: PromiseLike<unknown>, constraint: string) => {
  const error = await Promise.resolve(query).then(
    () => undefined,
    (cause) => cause,
  );
  expect(`${error?.message} ${error?.cause?.message}`).toContain(constraint);
};

describe('device_exec_grants scope', () => {
  const base = {
    deviceId: 'dev-1',
    granteeId,
    grantedBy: ownerId,
    status: 'approved' as const,
    workspaceId,
  };

  it('approves nothing, and covers one use, when a write names no status or scope', async () => {
    const [row] = await db
      .insert(deviceExecGrants)
      .values({ ...base, status: undefined })
      .returning();
    expect(row).toMatchObject({ scope: 'once', status: 'pending' });
    expect(
      await new DeviceExecGrantModel(db, workspaceId).findActive('dev-1', granteeId),
    ).toBeUndefined();
  });

  it('opens the whole person only when the owner grants or approves it', async () => {
    const model = new DeviceExecGrantModel(db, workspaceId);
    const { request } = await model.request({ deviceId: 'dev-1', granteeId });
    expect(request.scope).toBe('once');
    const approved = await model.decide({
      decidedBy: ownerId,
      decision: 'approve',
      id: request.id,
    });
    expect(approved?.scope).toBe('user');
    expect((await model.findActive('dev-1', granteeId))?.id).toBe(request.id);

    const granted = await model.grant({ deviceId: 'dev-2', grantedBy: ownerId, granteeId });
    expect(granted.scope).toBe('user');
    // Granting over a pending request widens the row the request already made.
    const { request: second } = await model.request({ deviceId: 'dev-3', granteeId });
    const taken = await model.grant({ deviceId: 'dev-3', grantedBy: ownerId, granteeId });
    expect(taken).toMatchObject({ id: second.id, scope: 'user' });
  });

  it('matches each scope only for the run, Channel, Agent or person it covers', async () => {
    const { channel, coder, other } = fixture;
    await db.insert(deviceExecGrants).values([
      { ...base, operationId: 'op-once', scope: 'once' },
      { ...base, operationId: 'op-1', scope: 'operation' },
      { ...base, agentId: coder.id, channelId: channel.id, scope: 'channel' },
      { ...base, agentId: other.id, scope: 'agent' },
    ]);
    const model = new DeviceExecGrantModel(db, workspaceId);

    // A person's own terminal (no operationId) sees none of the agent-scoped grants.
    expect(await model.findActive('dev-1', granteeId)).toBeUndefined();
    // An unrelated run sees nothing.
    expect(await model.findActive('dev-1', granteeId, { operationId: 'op-other' })).toBeUndefined();
    // Each narrow scope matches only its exact target.
    expect((await model.findActive('dev-1', granteeId, { operationId: 'op-once' }))?.scope).toBe(
      'once',
    );
    expect((await model.findActive('dev-1', granteeId, { operationId: 'op-1' }))?.scope).toBe(
      'operation',
    );
    expect(
      (
        await model.findActive('dev-1', granteeId, {
          agentId: coder.id,
          channelId: channel.id,
          operationId: 'op-2',
        })
      )?.scope,
    ).toBe('channel');
    expect(
      await model.findActive('dev-1', granteeId, {
        agentId: coder.id,
        channelId: 'other-channel',
        operationId: 'op-2',
      }),
    ).toBeUndefined();
    expect(
      (await model.findActive('dev-1', granteeId, { agentId: other.id, operationId: 'op-3' }))
        ?.scope,
    ).toBe('agent');

    // All four active grants appear in listActive until spent or revoked.
    expect(await model.listActive('dev-1')).toHaveLength(4);

    // Acquiring a `once` grant spends it atomically so a second call is refused and it leaves listActive.
    const [firstAcquire, secondAcquire] = await Promise.all([
      model.acquireActive('dev-1', granteeId, { operationId: 'op-once' }),
      model.acquireActive('dev-1', granteeId, { operationId: 'op-once' }),
    ]);
    const winners = [firstAcquire, secondAcquire].filter(Boolean);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.singleUse).toBe(true);
    expect(await model.findActive('dev-1', granteeId, { operationId: 'op-once' })).toBeUndefined();
    expect(await model.listActive('dev-1')).toHaveLength(3);
  });

  it('prefers a reusable grant over burning an unspent once grant', async () => {
    const { coder } = fixture;
    await db.insert(deviceExecGrants).values([
      { ...base, operationId: 'op-both', scope: 'once' },
      { ...base, agentId: coder.id, scope: 'agent' },
    ]);
    const model = new DeviceExecGrantModel(db, workspaceId);
    const acquired = await model.acquireActive('dev-1', granteeId, {
      agentId: coder.id,
      operationId: 'op-both',
    });
    expect(acquired?.singleUse).toBe(false);
    expect(acquired?.grant.scope).toBe('agent');
    // The once grant is still unspent.
    const onlyOnce = await model.findActive('dev-1', granteeId, { operationId: 'op-both' });
    expect(onlyOnce?.scope).toBe('once');
  });

  it('approves scoped requests without revoking grants for other Agents', async () => {
    const { channel, coder, other } = fixture;
    const model = new DeviceExecGrantModel(db, workspaceId);

    const { request: r1 } = await model.request({
      deviceId: 'dev-1',
      granteeId,
      operationId: 'op-coder',
    });
    const { request: r2 } = await model.request({
      deviceId: 'dev-1',
      granteeId,
      operationId: 'op-other',
    });
    expect(r1.id).not.toBe(r2.id);

    const g1 = await model.decide({
      decidedBy: ownerId,
      decision: 'approve',
      id: r1.id,
      scope: 'channel',
      target: { agentId: coder.id, channelId: channel.id, operationId: 'op-coder' },
    });
    const g2 = await model.decide({
      decidedBy: ownerId,
      decision: 'approve',
      id: r2.id,
      scope: 'agent',
      target: { agentId: other.id, operationId: 'op-other' },
    });
    expect(g1).toMatchObject({ agentId: coder.id, channelId: channel.id, scope: 'channel' });
    expect(g2).toMatchObject({ agentId: other.id, channelId: null, scope: 'agent' });
    expect(await model.listActive('dev-1')).toHaveLength(2);

    // Revoking one grant by id leaves the other active.
    expect(await model.revokeById({ deviceId: 'dev-1', id: g1!.id, revokedBy: ownerId })).toBe(
      true,
    );
    expect((await model.listActive('dev-1')).map((g) => g.id)).toEqual([g2!.id]);
  });

  it('keeps one open request per run, so two Agents of one person are answered apart', async () => {
    const pending = { ...base, grantedBy: null, status: 'pending' as const };
    await db
      .insert(deviceExecGrants)
      .values([{ ...pending, operationId: 'op-1' }, { ...pending, operationId: 'op-2' }, pending]);
    for (const operationId of ['op-1', null])
      await violates(
        db.insert(deviceExecGrants).values({ ...pending, operationId }),
        'device_exec_grants_pending_run_unique',
      );
  });

  it('drops only the grants that name a deleted Agent', async () => {
    const { coder, other } = fixture;
    await db.insert(deviceExecGrants).values([
      { ...base, note: 'wide', scope: 'user' },
      { ...base, agentId: coder.id, note: 'coder', scope: 'agent' },
      { ...base, agentId: other.id, note: 'other', scope: 'agent' },
    ]);
    await db.delete(agents).where(eq(agents.id, coder.id));
    const left = await db.select({ note: deviceExecGrants.note }).from(deviceExecGrants);
    expect(left.map((row) => row.note).sort()).toEqual(['other', 'wide']);
  });
});

describe('device_exec_grants for an Agent run', () => {
  const base = {
    action: 'run' as const,
    deviceId: 'mac-1',
    granteeId,
    status: 'approved' as const,
    workingDirectory: '/repo',
    workspaceId,
  };
  const insert = (values: Partial<typeof deviceExecGrants.$inferInsert>) =>
    db
      .insert(deviceExecGrants)
      .values({ ...base, ...values })
      .returning();

  it('is never read, decided or revoked as a grant to run commands', async () => {
    const model = new DeviceExecGrantModel(db, workspaceId);
    await insert({ grantedBy: ownerId, scope: 'user' });
    const [pending] = await insert({ jobId: fixture.job.id, scope: 'once', status: 'pending' });

    expect(await model.findActive('mac-1', granteeId)).toBeUndefined();
    expect(await model.listOpen('mac-1')).toEqual([]);
    expect(await model.findById(pending.id)).toBeUndefined();
    expect(
      await model.decide({ decidedBy: ownerId, decision: 'approve', id: pending.id }),
    ).toBeUndefined();

    // Granting and revoking exec leaves the run grants as they were.
    const exec = await model.grant({ deviceId: 'mac-1', grantedBy: ownerId, granteeId });
    expect(await model.revokeOpen({ deviceId: 'mac-1', granteeId, revokedBy: ownerId })).toEqual([
      exec.id,
    ]);
    const runs = await db
      .select({ revokedAt: deviceExecGrants.revokedAt, status: deviceExecGrants.status })
      .from(deviceExecGrants)
      .where(eq(deviceExecGrants.action, 'run'));
    expect(runs.map((row) => row.status).sort()).toEqual(['approved', 'pending']);
    expect(runs.every((row) => row.revokedAt === null)).toBe(true);
  });

  it('keeps one open request per waiting job, apart from an exec request', async () => {
    const request = { jobId: fixture.job.id, scope: 'once' as const, status: 'pending' as const };
    await insert(request);
    await violates(insert(request), 'device_exec_grants_pending_run_unique');
    await insert({ action: 'exec', status: 'pending', workingDirectory: null });
  });

  it('goes only with the job, Agent or Channel its scope names', async () => {
    const { channel, coder, job } = fixture;
    await insert({ jobId: job.id, scope: 'once' });
    await insert({ agentId: coder.id, channelId: channel.id, scope: 'channel' });
    await insert({ agentId: coder.id, scope: 'agent' });
    await insert({ scope: 'user' });
    const scopes = async () =>
      (await db.select({ scope: deviceExecGrants.scope }).from(deviceExecGrants))
        .map((row) => row.scope)
        .sort();
    await db.delete(channels).where(eq(channels.id, channel.id));
    expect(await scopes()).toEqual(['agent', 'user']);
    await db.delete(agents).where(eq(agents.id, coder.id));
    expect(await scopes()).toEqual(['user']);
  });
});

describe('assertDeviceGrantTarget', () => {
  const run = { action: 'run', scope: 'user', workingDirectory: '/repo' } as const;

  it.each([
    {},
    { operationId: 'op-1' },
    { scope: 'user' },
    { operationId: 'op-1', scope: 'once' },
    { operationId: 'op-1', scope: 'operation' },
    { agentId: 'a', scope: 'agent' },
    { agentId: 'a', channelId: 'c', scope: 'channel' },
    run,
    { ...run, jobId: 'j', scope: 'once' },
    { ...run, agentId: 'a', scope: 'agent' },
    { ...run, agentId: 'a', channelId: 'c', scope: 'channel' },
  ] as const)('accepts %j', (target) => {
    expect(() => assertDeviceGrantTarget(target)).not.toThrow();
  });

  it.each([
    [{ scope: 'agent' }, 'needs agentId'],
    [{ agentId: 'a' }, 'cannot have agentId'],
    [{ agentId: 'a', scope: 'channel' }, 'needs channelId'],
    [{ channelId: 'c', scope: 'channel' }, 'needs agentId'],
    [{ agentId: 'a', channelId: 'c', scope: 'agent' }, 'cannot have channelId'],
    [{ scope: 'operation' }, 'needs operationId'],
    [{ jobId: 'j', scope: 'once' }, 'cannot have jobId'],
    [{ workingDirectory: '/repo' }, 'cannot have workingDirectory'],
    [{ action: 'run', scope: 'user' }, 'needs workingDirectory'],
    [{ action: 'run', workingDirectory: '/repo' }, 'needs jobId'],
    [{ ...run, scope: 'once' }, 'needs jobId'],
    [{ ...run, jobId: 'j' }, 'cannot have jobId'],
    [{ ...run, operationId: 'op-1', scope: 'operation' }, 'cannot have operation scope'],
  ] as const)('refuses %j', (target, message) => {
    expect(() => assertDeviceGrantTarget(target)).toThrow(message);
  });
});

it('keeps grants from before scopes person-wide, and can be replayed', async () => {
  const file = path.resolve(__dirname, '../../../migrations/0258_device_grant_scopes.sql');
  const statements = readFileSync(file, 'utf8').split('--> statement-breakpoint');
  const rollback = new Error('rollback');
  await db
    .transaction(async (tx) => {
      // The table as it was before this migration, with one grant in it.
      await tx.execute(
        sql.raw(`ALTER TABLE device_exec_grants ALTER COLUMN status SET DEFAULT 'approved'`),
      );
      for (const column of [
        'action',
        'working_directory',
        'scope',
        'agent_id',
        'channel_id',
        'operation_id',
        'job_id',
      ])
        await tx.execute(sql.raw(`ALTER TABLE device_exec_grants DROP COLUMN ${column}`));
      const insert = (deviceId: string) =>
        tx.execute(
          sql`INSERT INTO device_exec_grants (workspace_id, device_id, grantee_id, granted_by) VALUES (${workspaceId}, ${deviceId}, ${granteeId}, ${ownerId})`,
        );
      await insert('before');
      for (const statement of statements) await tx.execute(sql.raw(statement));
      await insert('after');
      for (const statement of statements) await tx.execute(sql.raw(statement));

      const rows = await tx
        .select({
          action: deviceExecGrants.action,
          deviceId: deviceExecGrants.deviceId,
          scope: deviceExecGrants.scope,
          status: deviceExecGrants.status,
        })
        .from(deviceExecGrants)
        .orderBy(deviceExecGrants.deviceId);
      expect(rows).toEqual([
        { action: 'exec', deviceId: 'after', scope: 'once', status: 'pending' },
        { action: 'exec', deviceId: 'before', scope: 'user', status: 'approved' },
      ]);
      throw rollback;
    })
    .catch((error) => {
      if (error !== rollback) throw error;
    });
});
