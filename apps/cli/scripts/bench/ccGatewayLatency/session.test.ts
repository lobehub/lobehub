import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/api/client', () => ({ getTrpcClient: vi.fn() }));
vi.mock('../../../src/settings', () => ({ resolveAgentGatewayUrl: vi.fn() }));

const { BenchSession, patchEvidence } = await import('./session');

describe('patchEvidence', () => {
  it('reads ids and whether any upsert carries text, reasoning or tool calls', () => {
    expect(
      patchEvidence([
        { message: { content: '', id: 'a' } },
        { message: { content: 'hi', id: 'b' } },
      ]),
    ).toEqual({ patchedContent: true, patchedMessageIds: ['a', 'b'] });
    expect(
      patchEvidence([{ message: { id: 'a', reasoning: { content: 'x' } } }]).patchedContent,
    ).toBe(true);
    expect(patchEvidence([{ message: { id: 'a', tools: [{ id: 't' }] } }]).patchedContent).toBe(
      true,
    );
    expect(patchEvidence([{ message: { content: '', id: 'a' } }])).toEqual({
      patchedContent: false,
      patchedMessageIds: ['a'],
    });
    expect(patchEvidence(undefined)).toEqual({ patchedContent: false, patchedMessageIds: [] });
  });
});

describe('BenchSession.resolveApproval', () => {
  it('resolves a card once when its request frame is delivered twice', async () => {
    const mutate = vi.fn().mockResolvedValue({});
    const query = vi.fn().mockResolvedValue([
      {
        id: 'row-1',
        pluginIntervention: { batchId: 'b', operationId: 'op' },
        tool_call_id: 'tc-1',
      },
    ]);
    const client = {
      aiAgent: { resolveAgentInterventionBySource: { mutate } },
      message: { getMessages: { query } },
    };
    const session = new (BenchSession as any)(client, {});
    const record = { events: [], marks: {}, scenario: 'approve', topicId: 't' };
    const input = { agentId: 'a', approval: 'approve' };
    const since = () => 1;

    await Promise.all([
      session.resolveApproval(record, input, 'tc-1', since),
      session.resolveApproval(record, input, 'tc-1', since),
    ]);

    expect(mutate).toHaveBeenCalledTimes(1);
  });
});
