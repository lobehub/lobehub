import { describe, expect, it } from 'vitest';

import {
  ExecAgentSchema,
  ExecAgentsSchema,
  foldLegacyUserMessageFields,
  MAX_EXEC_AGENTS_TASKS,
} from './execSchemas';

const quote = { content: 'Quoted reply', id: 'selection-1', source: 'text' as const };
const page = { content: 'Selected paragraph', id: 'page-selection-1', pageId: 'page-1' };

it('retains a known history revision and refuses malformed revisions', () => {
  const base = { agentId: 'agent-1', prompt: 'Hello' };
  expect(ExecAgentSchema.parse({ ...base, historyRev: 0 }).historyRev).toBe(0);
  for (const historyRev of [-1, 1.1, '2', Number.MAX_SAFE_INTEGER + 1]) {
    expect(ExecAgentSchema.safeParse({ ...base, historyRev }).success).toBe(false);
  }
});

it.each(['maxLlmCalls', 'maxSteps'] as const)('takes a positive whole number as %s', (limit) => {
  const base = { agentId: 'agent-1', prompt: 'Hello' };
  expect(ExecAgentSchema.parse({ ...base, [limit]: 60 })[limit]).toBe(60);
  expect(ExecAgentSchema.parse(base)).not.toHaveProperty(limit);
  // The last one does not fit an integer of the database.
  for (const value of [0, -1, 1.5, '60', 2 ** 31]) {
    expect(ExecAgentSchema.safeParse({ ...base, [limit]: value }).success).toBe(false);
  }
});

it('reserves webhook ingress for the server in both single and batch exec', () => {
  const task = { agentId: 'agent-1', prompt: 'Hello', trigger: 'webhook' };
  expect(ExecAgentSchema.safeParse(task).success).toBe(false);
  expect(ExecAgentsSchema.safeParse({ tasks: [task] }).success).toBe(false);
});

describe('foldLegacyUserMessageFields', () => {
  it('folds the deprecated top-level selections into userMessage.metadata', () => {
    const input = ExecAgentSchema.parse({
      agentId: 'agent-1',
      contextSelections: [quote],
      pageSelections: [page],
      prompt: 'Explain this',
    });

    const folded = foldLegacyUserMessageFields(input);

    expect(folded).not.toHaveProperty('contextSelections');
    expect(folded).not.toHaveProperty('pageSelections');
    expect(folded.userMessage).toEqual({
      metadata: { contextSelections: [quote], pageSelections: [page] },
    });
  });

  it('lets userMessage win when a client sends both shapes', () => {
    const newer = { ...quote, content: 'Newer quote' };
    const input = ExecAgentSchema.parse({
      agentId: 'agent-1',
      contextSelections: [quote],
      prompt: 'Explain this',
      userMessage: { editorData: { root: {} }, metadata: { contextSelections: [newer] } },
    });

    expect(foldLegacyUserMessageFields(input).userMessage).toEqual({
      editorData: { root: {} },
      metadata: { contextSelections: [newer] },
    });
  });

  it('leaves a request without legacy fields untouched', () => {
    const input = ExecAgentSchema.parse({ agentId: 'agent-1', prompt: 'Hello' });

    expect(foldLegacyUserMessageFields(input)).toEqual(input);
  });

  it('strips server-owned fields a client puts in userMessage.metadata', () => {
    const input = ExecAgentSchema.parse({
      agentId: 'agent-1',
      prompt: 'Hello',
      userMessage: {
        metadata: { agentSender: { id: 'agt_x' }, contextSelections: [quote], trigger: 'bot' },
      },
    });

    expect(input.userMessage).toEqual({ metadata: { contextSelections: [quote] } });
  });
});

describe('ExecAgentSchema appContext', () => {
  // zod strips undeclared keys and still answers 200: without the field the
  // Goal page chat reached the server with no goal and the agent guessed one.
  it('keeps the viewed goal of the Goal page side conversation', () => {
    const input = ExecAgentSchema.parse({
      agentId: 'agent-1',
      appContext: { scope: 'main', viewedGoal: { goalId: 'goal-viewed' } },
      prompt: 'How is this goal going?',
    });

    expect(input.appContext?.viewedGoal).toEqual({ goalId: 'goal-viewed' });
  });
});

describe('ExecAgentsSchema', () => {
  const task = { agentId: 'agent-1', prompt: 'Hello' };

  it('accepts a batch up to the task limit', () => {
    const tasks = Array.from({ length: MAX_EXEC_AGENTS_TASKS }, () => task);
    expect(ExecAgentsSchema.safeParse({ tasks }).success).toBe(true);
  });

  it('rejects a batch over the task limit', () => {
    const tasks = Array.from({ length: MAX_EXEC_AGENTS_TASKS + 1 }, () => task);
    expect(ExecAgentsSchema.safeParse({ tasks }).success).toBe(false);
  });
});
