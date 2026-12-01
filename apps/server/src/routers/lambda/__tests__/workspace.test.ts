// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { workspaceRouter } from '@/business/server/lambda-routers/workspace';

describe('workspaceRouter.getById', () => {
  it('returns null in the community build for a personal request', async () => {
    // No `X-Workspace-Id` in context: the procedure stays on the personal path,
    // which the community build stubs out. A *workspace* scope is verified before
    // this handler runs — see `device/workspaceScope.test.ts`, which drives the
    // same procedure with a workspace id and expects FORBIDDEN for non-members.
    const caller = workspaceRouter.createCaller({ serverDB: {}, userId: 'user-1' } as never);

    await expect(caller.getById()).resolves.toBeNull();
  });
});
