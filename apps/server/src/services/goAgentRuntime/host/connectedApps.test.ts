// @vitest-environment node
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { ComposioService } from '@/server/services/composio';
import { MarketService } from '@/server/services/market';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, executeResult, ids, request, scope, seed, services } from './host.testHelper';
import { toolRunFacts } from './runtime';
import { ToolHost } from './toolHost';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/business/server/agent-share/gate', async () =>
  (await import('@/server/services/aiAgent/shareGate/testSlots')).shareGateSlot(),
);

const db = await getTestDB();
beforeEach(() => seed(db));
afterAll(async () => {
  vi.restoreAllMocks();
  await clean(db);
});

it.each([
  ['the user', undefined],
  ['a visitor', { agentId: ids.agent, shareId: 'share', visitorUserId: 'visitor' }],
])('names the account of a connected app that %s works with', async (_name, shareVisitor) => {
  const executed = { content: 'done', success: true };
  const skill = vi
    .spyOn(MarketService.prototype, 'executeLobehubSkill')
    .mockResolvedValue(executed);
  const composio = vi
    .spyOn(ComposioService.prototype, 'executeComposioTool')
    .mockResolvedValue(executed);
  const facts = toolRunFacts({
    operationToolSet: {
      enabledToolIds: [],
      sourceMap: { gmail: 'composio', linear: 'lobehubSkill' },
    },
    principal: { actor: { shareVisitor } },
  } as never);
  const visiting = shareVisitor && { visitor: { shareId: 'share', userId: 'visitor' } };
  const send = async (identifier: string) => {
    const manifest = { accountParam: 'link_id', api: [], identifier, meta: {} };
    const message = await request(facts, {
      apiName: 'list_issues',
      argumentsJson: '{"link_id":"second"}',
      dispatchId: identifier,
      identifier,
      manifestJson: JSON.stringify(manifest),
      scope: { ...scope, ...visiting },
    });
    expect(await executeResult(new ToolHost(services(db)), message)).toMatchObject(executed);
  };
  await send('linear');
  await send('gmail');
  const isShareVisitor = !!shareVisitor;
  expect(skill).toHaveBeenCalledWith(
    expect.objectContaining({
      args: { link_id: 'second' },
      context: { isShareVisitor, topicId: ids.topic },
      manifest: expect.objectContaining({ accountParam: 'link_id' }),
    }),
  );
  expect(composio).toHaveBeenCalledWith(
    expect.objectContaining({ args: { link_id: 'second' }, isShareVisitor }),
  );
});
