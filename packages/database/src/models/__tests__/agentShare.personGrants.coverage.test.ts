// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import type { LobeChatDatabase } from '../../type';
import { reportPersonGrants } from '../agentShare/personGrants';

const serverDB: LobeChatDatabase = await getTestDB();

describe('reportPersonGrants', () => {
  it('reports nothing when the share was already destroyed', async () => {
    const observer = vi.fn();

    // The sweep runs after the share row is gone; there is no agent or workspace
    // left to attribute the grant change to, so the observer must stay untouched.
    await reportPersonGrants(serverDB, observer, {
      actorUserId: 'agent-share-gone-actor',
      changes: [{ after: null, before: null }],
      shareId: '00000000-0000-0000-0000-000000000000',
    });

    expect(observer).not.toHaveBeenCalled();
  });
});
