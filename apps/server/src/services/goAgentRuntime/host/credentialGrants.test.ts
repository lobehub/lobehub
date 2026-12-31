// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { agentOperations, messagePlugins } from '@/database/schemas';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { renewCredentialGrants } from './credentialGrants';
import { clean, ids, scope, seed } from './host.testHelper';
import { loadOperation } from './operation';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const ref = { credentialId: 17, deviceId: 'managed-a', key: 'build', workspaceId: null };
const authorize = {
  apiName: 'authorizeDeviceCredential',
  arguments: JSON.stringify(ref),
  id: ids.toolCall,
  identifier: 'lobe-creds',
  type: 'builtin',
};

const setCard = (id: string, resolutionRequestId: string, status = 'approved') =>
  db
    .update(messagePlugins)
    .set({ intervention: { operationId: ids.turn, resolutionRequestId, status } as never })
    .where(eq(messagePlugins.id, id));
async function addCall(
  id: string,
  apiName: string,
  args: object,
  identifier = 'lobe-local-system',
) {
  await new MessageModel(db, ids.user).create(
    {
      agentId: ids.agent,
      content: '',
      parentId: ids.assistant,
      plugin: { apiName, arguments: JSON.stringify(args), identifier, type: 'builtin' } as never,
      role: 'tool',
      tool_call_id: id,
      topicId: ids.topic,
    },
    id,
  );
}
/** Runs the call and returns the credentials the turn may use after that. */
async function grants(toolMessageId = ids.tool, identifier = 'lobe-creds') {
  const operation = await loadOperation(db, ids.turn, scope as never);
  await renewCredentialGrants(db, operation, { identifier, toolMessageId });
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, ids.turn));
  return row.metadata?.managedCredentialApprovals;
}

beforeEach(() => seed(db, { tool: authorize }));
afterAll(() => clean(db));

it('allows the credential of an approved card only', async () => {
  expect(await grants()).toBeUndefined();
  await setCard(ids.tool, 'first', 'pending');
  expect(await grants()).toBeUndefined();
  await setCard(ids.tool, 'first', 'rejected');
  expect(await grants()).toBeUndefined();
  await setCard(ids.tool, 'first');
  expect(await grants()).toEqual([ref]);
});

it('keeps what the next approved command names, and drops the rest, as a new run did', async () => {
  await setCard(ids.tool, 'first');
  await grants();
  await addCall('command', 'runCommand', { command: 'make', credentialKey: 'build' });
  await setCard('command', 'second');
  expect(await grants('command', 'lobe-local-system')).toEqual([ref]);

  await addCall('unrelated', 'crawl', {}, 'lobe-web-browsing');
  // A call nobody had to approve belongs to the same run.
  expect(await grants('unrelated', 'lobe-web-browsing')).toEqual([ref]);
  await setCard('unrelated', 'third');
  expect(await grants('unrelated', 'lobe-web-browsing')).toEqual([]);
});

it('does not take back what the turn was allowed since the decision', async () => {
  await setCard(ids.tool, 'first');
  await grants();
  const more = [ref, { ...ref, key: 'deploy' }];
  await db
    .update(agentOperations)
    .set({ metadata: { managedCredentialApprovals: more, managedCredentialDecision: 'first' } });
  expect(await grants()).toEqual(more);
});
