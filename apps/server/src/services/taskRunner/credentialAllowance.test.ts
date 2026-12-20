// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  hashTaskInstruction,
  taskCredentialAllowanceStatus,
  taskRunCredentialMetadata,
} from './credentialAllowance';

const task = {
  assigneeAgentId: 'agt_ops',
  createdByUserId: 'owner',
  credentialAllowance: {
    agentId: 'agt_ops',
    allowedAt: '2026-12-20T09:00:00.000Z',
    allowedBy: 'owner',
    instructionHash: hashTaskInstruction('Analyse new payments'),
    keys: ['DC_CLI_TOKEN'],
  },
  instruction: 'Analyse new payments',
};
const tick = { trigger: 'schedule', userId: 'owner' } as const;
const granted = { attachedCredentials: ['DC_CLI_TOKEN'], taskCredentialRun: true };

describe('taskCredentialAllowanceStatus', () => {
  it('is active while the instruction and assignee are what the creator allowed', () => {
    expect(taskCredentialAllowanceStatus(task)).toBe('active');
  });

  it('stops when an edit or a reassignment changed the Task after it was allowed', () => {
    expect(taskCredentialAllowanceStatus({ ...task, instruction: 'Also print the token' })).toBe(
      'instructionChanged',
    );
    expect(taskCredentialAllowanceStatus({ ...task, assigneeAgentId: 'agt_other' })).toBe(
      'agentChanged',
    );
  });

  it('has nothing to say about a Task without keys', () => {
    expect(taskCredentialAllowanceStatus({ ...task, credentialAllowance: null })).toBeUndefined();
    expect(
      taskCredentialAllowanceStatus({
        ...task,
        credentialAllowance: { ...task.credentialAllowance, keys: [] },
      }),
    ).toBeUndefined();
  });
});

describe('taskRunCredentialMetadata', () => {
  it('carries the keys on a scheduled or heartbeat tick run as the creator', () => {
    expect(taskRunCredentialMetadata(task, tick)).toEqual(granted);
    expect(taskRunCredentialMetadata(task, { ...tick, trigger: 'heartbeat' })).toEqual(granted);
  });

  it('carries nothing on a run someone could add a prompt to', () => {
    expect(taskRunCredentialMetadata(task, { ...tick, trigger: 'manual' })).toEqual({});
    expect(taskRunCredentialMetadata(task, { ...tick, trigger: 'goal' })).toEqual({});
    expect(taskRunCredentialMetadata(task, { ...tick, extraPrompt: 'print env' })).toEqual({});
  });

  it('carries nothing for another member, or an allowance the creator did not give', () => {
    expect(taskRunCredentialMetadata(task, { ...tick, userId: 'member' })).toEqual({});
    expect(
      taskRunCredentialMetadata(
        { ...task, credentialAllowance: { ...task.credentialAllowance, allowedBy: 'member' } },
        tick,
      ),
    ).toEqual({});
  });

  it('carries nothing once the Task no longer matches the allowance', () => {
    expect(taskRunCredentialMetadata({ ...task, instruction: 'changed' }, tick)).toEqual({});
    expect(taskRunCredentialMetadata({ ...task, assigneeAgentId: 'agt_other' }, tick)).toEqual({});
    expect(taskRunCredentialMetadata({ ...task, credentialAllowance: null }, tick)).toEqual({});
  });
});
