// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import type { NewAgentInboxMessage } from '../../schemas';
import { agentInboxMessages, agents, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentInboxModel } from '../agentInbox';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'inbox-search-cov-a-owner';
const workspaceId = 'inbox-search-cov-a-ws';
const agentId = 'inbox-search-cov-a-agent';

const seedItem = async (values: Partial<NewAgentInboxMessage> & { sender: string }) => {
  const [row] = await serverDB
    .insert(agentInboxMessages)
    .values({
      agentId,
      receivedAt: new Date('2026-10-01T00:00:00.000Z'),
      sourceId: randomUUID(),
      sourceType: 'mail',
      userId: ownerId,
      workspaceId,
      ...values,
    })
    .returning();
  return row;
};

let bank: { id: string };
let shop: { id: string };
let friend: { id: string };

beforeEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [ownerId]));
  await serverDB.insert(users).values({ id: ownerId });
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: workspaceId, primaryOwnerId: ownerId, slug: workspaceId });
  await serverDB
    .insert(agents)
    .values({ id: agentId, userId: ownerId, visibility: 'private', workspaceId });

  bank = await seedItem({
    preview: 'Your monthly statement is attached',
    receivedAt: new Date('2026-10-01T09:00:00.000Z'),
    sender: 'Alerts@Bank.example',
    title: 'Statement ready',
  });
  shop = await seedItem({
    preview: 'Your parcel is on the way',
    receivedAt: new Date('2026-10-02T09:00:00.000Z'),
    sender: 'noreply@shop.example',
    title: 'Order SHIPPED',
  });
  friend = await seedItem({
    preview: 'Meet at the bank cafe?',
    receivedAt: new Date('2026-10-03T09:00:00.000Z'),
    sender: 'friend@mail.example',
    title: 'Lunch tomorrow',
  });
});

afterEach(async () => {
  // Workspace, agent and inbox rows cascade from the user.
  await serverDB.delete(users).where(inArray(users.id, [ownerId]));
});

const methods = ['list', 'listSummaries'] as const;

describe.each(methods)('AgentInboxModel.%s search filters', (method) => {
  const query = async (params: Parameters<AgentInboxModel['list']>[0]) => {
    const model = new AgentInboxModel(serverDB, ownerId, workspaceId);
    const rows = await model[method]({ agentId, ...params });
    return rows.map((row) => row.id);
  };

  it('returns every item newest first without a search filter', async () => {
    expect(await query({})).toEqual([friend.id, shop.id, bank.id]);
  });

  it('receivedBefore keeps only items strictly older than the bound', async () => {
    // The shop mail arrived exactly at the bound, so it is excluded.
    expect(await query({ receivedBefore: new Date('2026-10-02T09:00:00.000Z') })).toEqual([
      bank.id,
    ]);
    expect(await query({ receivedBefore: new Date('2026-10-02T09:00:00.001Z') })).toEqual([
      shop.id,
      bank.id,
    ]);
  });

  it('receivedBefore combines with receivedAfter into a window', async () => {
    expect(
      await query({
        receivedAfter: new Date('2026-10-02T00:00:00.000Z'),
        receivedBefore: new Date('2026-10-03T00:00:00.000Z'),
      }),
    ).toEqual([shop.id]);
  });

  it('fromContains matches a case-insensitive substring of the sender only', async () => {
    expect(await query({ fromContains: 'bank.EXAMPLE' })).toEqual([bank.id]);
    // "bank" also appears in the friend's preview, which fromContains does not search.
    expect(await query({ fromContains: 'bank' })).toEqual([bank.id]);
    expect(await query({ fromContains: 'nobody' })).toEqual([]);
  });

  it('subjectContains matches a case-insensitive substring of the subject only', async () => {
    expect(await query({ subjectContains: 'shipped' })).toEqual([shop.id]);
    // "parcel" is only in the preview, not the subject.
    expect(await query({ subjectContains: 'parcel' })).toEqual([]);
  });

  it('queryContains searches the subject, the sender and the preview', async () => {
    // Sender of the bank mail, preview of the friend mail.
    expect(await query({ queryContains: 'BANK' })).toEqual([friend.id, bank.id]);
    // Subject only.
    expect(await query({ queryContains: 'lunch' })).toEqual([friend.id]);
    // Preview only.
    expect(await query({ queryContains: 'parcel' })).toEqual([shop.id]);
    expect(await query({ queryContains: 'invoice' })).toEqual([]);
  });

  it('combines the search filters with AND', async () => {
    expect(await query({ fromContains: 'example', subjectContains: 'order' })).toEqual([shop.id]);
    expect(await query({ fromContains: 'friend', queryContains: 'statement' })).toEqual([]);
  });
});
