import { describe, expect, it, vi } from 'vitest';

import { buildLocalHeterogeneousSystemContext } from './localSystemContext';

vi.mock('./localUncommittedChanges', () => ({ readLocalUncommittedChanges: vi.fn() }));

describe('buildLocalHeterogeneousSystemContext', () => {
  it("names the run's topic, agent and workspace after the other context", () => {
    const context = buildLocalHeterogeneousSystemContext({
      agentSystemContext: 'Project rules',
      identity: { agentId: 'agt_1', topicId: 'tpc_1', workspaceId: 'ws-1' },
    });

    expect(context).toMatch(
      /^Project rules\n\n<lobehub_run topic_id="tpc_1" agent_id="agt_1" workspace_id="ws-1" \/>\n/,
    );
    expect(context).toContain('`LOBEHUB_TOPIC_ID`');
  });

  it('leaves the workspace out of a personal run', () => {
    const context = buildLocalHeterogeneousSystemContext({
      identity: { agentId: 'agt_1', topicId: 'tpc_1', workspaceId: undefined },
    });

    expect(context).toContain('<lobehub_run topic_id="tpc_1" agent_id="agt_1" />');
    expect(context).not.toContain('LOBEHUB_WORKSPACE_ID');
  });

  it('adds nothing without a topic', () => {
    expect(
      buildLocalHeterogeneousSystemContext({ identity: { agentId: 'agt_1' } }),
    ).toBeUndefined();
  });
});
