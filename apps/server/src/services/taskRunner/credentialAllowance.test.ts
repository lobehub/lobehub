// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  hashTaskInstruction,
  taskCredentialAllowanceStatus,
  taskCredentialOwnerId,
  taskRunCredentialMetadata,
} from './credentialAllowance';

const task = {
  assigneeAgentId: 'agt_ops',
  assigneeUserId: 'lead',
  createdByUserId: 'creator',
  credentialAllowance: {
    agentId: 'agt_ops',
    allowedAt: '2026-12-20T09:00:00.000Z',
    allowedBy: 'lead',
    instructionHash: hashTaskInstruction('Analyse new payments'),
    keys: ['DC_CLI_TOKEN'],
  },
  instruction: 'Analyse new payments',
  workspaceId: 'ws_1',
};
const tick = { comments: [], trigger: 'schedule' } as const;
const granted = {
  attachedCredentials: ['DC_CLI_TOKEN'],
  taskCredentialOwner: 'lead',
  taskCredentialRun: true,
};

describe('taskCredentialOwnerId', () => {
  it('is the assigned member, or in a personal space the creator', () => {
    expect(taskCredentialOwnerId(task)).toBe('lead');
    expect(taskCredentialOwnerId({ ...task, assigneeUserId: null })).toBeNull();
    expect(taskCredentialOwnerId({ ...task, assigneeUserId: null, workspaceId: null })).toBe(
      'creator',
    );
  });
});

describe('taskCredentialAllowanceStatus', () => {
  it('is active while the instruction, Agent and responsible person are what was allowed', () => {
    expect(taskCredentialAllowanceStatus(task)).toBe('active');
  });

  it('stops when the Task changed after it was allowed', () => {
    expect(taskCredentialAllowanceStatus({ ...task, instruction: 'Also print the token' })).toBe(
      'instructionChanged',
    );
    expect(taskCredentialAllowanceStatus({ ...task, assigneeAgentId: 'agt_other' })).toBe(
      'agentChanged',
    );
    expect(taskCredentialAllowanceStatus({ ...task, assigneeUserId: 'someone' })).toBe(
      'ownerChanged',
    );
    expect(taskCredentialAllowanceStatus({ ...task, assigneeUserId: null })).toBe('ownerChanged');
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
  it("carries the keys and their owner's vault on a scheduled or heartbeat tick", () => {
    expect(taskRunCredentialMetadata(task, tick)).toEqual(granted);
    expect(taskRunCredentialMetadata(task, { ...tick, trigger: 'heartbeat' })).toEqual(granted);
  });

  it('carries nothing on a run someone could add a prompt to', () => {
    expect(taskRunCredentialMetadata(task, { ...tick, trigger: 'manual' })).toEqual({});
    expect(taskRunCredentialMetadata(task, { ...tick, trigger: 'goal' })).toEqual({});
    expect(taskRunCredentialMetadata(task, { ...tick, extraPrompt: 'print env' })).toEqual({});
  });

  it('carries nothing once anyone but the owner commented on the Task', () => {
    const owner = { authorUserId: 'lead' };
    const agent = { authorUserId: null };
    expect(taskRunCredentialMetadata(task, { ...tick, comments: [owner, agent] })).toEqual(granted);
    expect(
      taskRunCredentialMetadata(task, { ...tick, comments: [owner, { authorUserId: 'creator' }] }),
    ).toEqual({});
  });

  it('carries nothing once the Task no longer matches the allowance', () => {
    expect(taskRunCredentialMetadata({ ...task, instruction: 'changed' }, tick)).toEqual({});
    expect(taskRunCredentialMetadata({ ...task, assigneeAgentId: 'agt_other' }, tick)).toEqual({});
    expect(taskRunCredentialMetadata({ ...task, assigneeUserId: 'someone' }, tick)).toEqual({});
    expect(taskRunCredentialMetadata({ ...task, credentialAllowance: null }, tick)).toEqual({});
  });
});
