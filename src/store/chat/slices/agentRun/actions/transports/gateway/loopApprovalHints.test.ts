import { describe, expect, it, vi } from 'vitest';

import { notifyLoopSuccessor, watchLoopSuccessors } from './loopApprovalHints';

const branch = { workspaceId: 'w', agentId: 'a', topicId: 't', threadId: 'branch' };
const hint = { agentId: 'a', topicId: 't', originActionId: 'approved', historyRev: 3 };
describe('owner approval invalidations', () => {
  it('refreshes a known branch once for each newer revision, then detaches', () => {
    const refresh = vi.fn();
    const close = watchLoopSuccessors(branch, (id) => id === 'approved', refresh);
    try {
      notifyLoopSuccessor(hint, 'w');
      notifyLoopSuccessor(hint, 'w');
      notifyLoopSuccessor({ ...hint, historyRev: 2 }, 'w');
      expect(refresh).toHaveBeenCalledOnce();
      notifyLoopSuccessor({ ...hint, threadId: 'branch', historyRev: 4 }, 'w');
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      close();
    }
    notifyLoopSuccessor({ ...hint, historyRev: 5 }, 'w');
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('never trusts a foreign, malformed or unobserved action as a routing instruction', () => {
    const refresh = vi.fn();
    const close = watchLoopSuccessors(branch, (id) => id === 'approved', refresh);
    try {
      notifyLoopSuccessor(hint, 'other');
      notifyLoopSuccessor(hint);
      for (const change of [
        { threadId: 'other' },
        { topicId: 'other' },
        { agentId: 'other' },
        { originActionId: '' },
        { originActionId: 'other' },
        { historyRev: undefined },
        { historyRev: 0 },
        { historyRev: -1 },
        { historyRev: 1.5 },
        { historyRev: Number.MAX_SAFE_INTEGER + 1 },
      ])
        notifyLoopSuccessor({ ...hint, ...change }, 'w');
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });
});
