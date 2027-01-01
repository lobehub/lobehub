// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { publishResourceEvent } from '@/server/services/resourceEvents';

import { AgentQuotaService } from '../index';

vi.mock('@/server/services/resourceEvents', () => ({ publishResourceEvent: vi.fn() }));

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'agent-quota-announce-owner';
const identity = { email: 'announce@example.com', externalAccountId: 'acc-announce-1' };
let capturedAt = 1_800_000_000_000;
const reading = (utilization: number) => ({
  capturedAt: (capturedAt += 1000),
  limitType: 'session',
  resetsAt: capturedAt + 3_600_000,
  scopeKey: '',
  utilization,
});

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: ownerId }]);
  vi.mocked(publishResourceEvent).mockClear();
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentQuotaService quota announcements', () => {
  it('publishes a change on the account resource when readings land', async () => {
    const service = new AgentQuotaService(serverDB, ownerId);

    const account = (await service.ingestSnapshot({
      identity,
      provider: 'claude-code',
      readings: [reading(20)],
    }))!;

    expect(publishResourceEvent).toHaveBeenCalledWith(
      { id: account.id, type: 'quotaAccount' },
      { actorId: ownerId, type: 'quota.updated' },
    );
  });

  it('stays quiet when no reading was stored', async () => {
    const service = new AgentQuotaService(serverDB, ownerId);

    await service.ingestSnapshot({ identity, provider: 'claude-code', readings: [] });

    expect(publishResourceEvent).not.toHaveBeenCalled();
  });
});
