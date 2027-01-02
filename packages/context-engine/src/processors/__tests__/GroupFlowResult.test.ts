import { describe, expect, it } from 'vitest';

import { GroupFlowResultProcessor } from '../GroupFlowResult';

const steps = [
  { agentIds: ['agt_a'], id: 'step-1', title: 'Draft', type: 'agents' },
  { agentIds: ['agt_b'], id: 'step-2', title: 'Review', type: 'agents' },
  { id: 'step-3', title: 'You check', type: 'confirm' },
  { agentIds: ['agt_a'], id: 'step-4', title: 'Publish', type: 'agents' },
];
const run = async (message: Record<string, unknown>) => {
  const result = await new GroupFlowResultProcessor().process({
    initialState: { messages: [] },
    isAborted: false,
    messages: [{ content: 'The draft.', id: 'tool-1', role: 'tool', ...message }] as any,
    metadata: {},
  });
  return result.messages[0].content;
};
const at = (stepId: string, extra?: Record<string, unknown>) => ({
  pluginState: { flow: { attempt: 1, runId: 'run_1', stepId, steps, ...extra } },
});

describe('GroupFlowResultProcessor', () => {
  it('says which step a result belongs to and that later ones have not run', async () => {
    const content = await run(at('step-1'));
    expect(content).toContain('The draft.\n\n[Step 1 of 4, "Draft".');
    expect(content).toContain('do not report on a later step');
  });

  it('marks the last step', async () => {
    expect(await run(at('step-4'))).toContain('It is the last step.');
  });

  it.each([
    ['a step of the user', at('step-3')],
    ['a single-step trial', at('step-1', { only: true })],
    ['a hold', { pluginState: { flow: { hold: 'cost', runId: 'run_1' } } }],
    ['any other tool', { pluginState: { path: '/a' } }],
    ['a tool without state', {}],
  ])('leaves %s alone', async (_, message) => {
    expect(await run(message)).toBe('The draft.');
  });

  it('leaves a result that is still empty alone', async () => {
    expect(await run({ ...at('step-1'), content: '' })).toBe('');
  });
});
