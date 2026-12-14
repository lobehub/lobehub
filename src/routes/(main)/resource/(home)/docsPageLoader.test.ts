import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import type { LoaderFunctionArgs } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { docsPageLoader } from './docsPageLoader';

const preHydrateBuiltinAgent = vi.fn(async () => true);
let activeSlug: string | null = null;

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  getActiveWorkspaceSlug: () => activeSlug,
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: { getState: () => ({ preHydrateBuiltinAgent }) },
}));

const run = (workspaceSlug?: string) =>
  docsPageLoader({
    params: { id: 'abc', workspaceSlug },
    request: new Request('https://app.test/resource/page/abc'),
  } as unknown as LoaderFunctionArgs);

describe('docsPageLoader', () => {
  beforeEach(() => {
    preHydrateBuiltinAgent.mockClear();
    activeSlug = null;
  });

  it('seeds the persisted page agent before the page paints', async () => {
    await run();

    expect(preHydrateBuiltinAgent).toHaveBeenCalledWith(BUILTIN_AGENT_SLUGS.pageAgent);
  });

  it('skips a navigation into another workspace', async () => {
    activeSlug = 'team-a';

    await run('team-b');

    expect(preHydrateBuiltinAgent).not.toHaveBeenCalled();
  });
});
