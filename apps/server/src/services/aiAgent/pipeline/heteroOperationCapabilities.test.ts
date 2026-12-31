import { describe, expect, it } from 'vitest';

import { heteroOperationCapabilities } from './heteroOperationCapabilities';

describe('heteroOperationCapabilities', () => {
  it('grants history reads and Channel messaging only to a Channel dispatch', () => {
    expect(heteroOperationCapabilities('read the discussion', { channel: true })).toEqual(
      expect.arrayContaining(['channel:read', 'channel:message']),
    );
    expect(heteroOperationCapabilities('read the discussion')).not.toContain('channel:read');
    expect(heteroOperationCapabilities('read the discussion')).not.toContain('channel:message');
  });
  it('keeps Channel messaging out of bot, chat, Task and server-started runs', () => {
    expect(heteroOperationCapabilities('send tj a message', { userTurn: true })).not.toContain(
      'channel:message',
    );
    expect(
      heteroOperationCapabilities('send tj a message', { taskId: 'task_1', userTurn: true }),
    ).not.toContain('channel:message');
    expect(heteroOperationCapabilities('tell the LobeHub agent')).not.toContain('channel:message');
  });

  it('keeps Topic posting off by default without affecting credential requests', () => {
    const capabilities = heteroOperationCapabilities('send an update', { userTurn: true });
    expect(capabilities).not.toContain('channel:post');
    expect(capabilities).toContain('vault:request');
  });

  it('lets a user Topic turn list and post without granting Channel history or Agent asks', () => {
    const capabilities = heteroOperationCapabilities('send an update', {
      channelsEnabled: true,
      userTurn: true,
    });
    expect(capabilities).toContain('channel:post');
    expect(capabilities).not.toContain('channel:read');
    expect(capabilities).not.toContain('channel:message');
  });

  it.each([
    ['a Task run', { taskId: 'task_1', taskRun: true }],
    ['a person’s turn in a Task topic', { taskId: 'task_1', userTurn: true }],
    ['a turn another agent sent', { agentSent: true }],
    ['a run the server started', {}],
  ])('lets %s list Channels and post', (_, options) => {
    const granted = heteroOperationCapabilities('send an update', {
      ...options,
      channelsEnabled: true,
    });
    expect(granted).toContain('channel:post');
    expect(granted).not.toContain('channel:read');
    expect(granted).not.toContain('channel:message');
  });

  it.each([
    ['a share visitor', { shareVisitor: true }],
    ['a bot conversation’s guest', { agentSent: true, botGuest: true }],
    ['a Channel, which has its own grant', { channel: true }],
  ])('keeps Topic posting out of a run that answers %s', (_, options) => {
    expect(
      heteroOperationCapabilities('send an update', {
        ...options,
        channelsEnabled: true,
        userTurn: true,
      }),
    ).not.toContain('channel:post');
  });

  it('grants goal management to a /goal run', () => {
    expect(heteroOperationCapabilities('/goal ship the report')).toContain('goal:manage');
  });

  it('grants goal management to a turn the user sent, however they word it', () => {
    expect(
      heteroOperationCapabilities('你能否跑一个goal，把邮箱体验补齐', { userTurn: true }),
    ).toContain('goal:manage');
  });

  it('keeps goal management out of user-looking Task and Channel runs', () => {
    // A Task brief is generated and a Channel message can come from anyone, so
    // neither is the owner asking; a Task run creating goals would let goals nest.
    const options = { userTurn: true };
    expect(
      heteroOperationCapabilities('run a goal', { ...options, taskId: 'task_1' }),
    ).not.toContain('goal:manage');
    expect(heteroOperationCapabilities('run a goal', { ...options, channel: true })).not.toContain(
      'goal:manage',
    );
  });

  it('still honours an explicit /goal on a Task run', () => {
    expect(heteroOperationCapabilities('/goal ship it', { taskId: 'task_1' })).toContain(
      'goal:manage',
    );
  });

  it('keeps goal management out of an ordinary run', () => {
    // Every hetero run used to carry it, so a server-started run (Task, goal
    // planning, wakeups) could drive `lh goal create` and start uncapped work.
    expect(heteroOperationCapabilities('fix the build')).toEqual([
      'caller:act',
      'hetero:ingest',
      'hetero:finish',
      'hetero:intervention:read',
      'tools:exec',
      'work:write',
    ]);
    expect(heteroOperationCapabilities(undefined)).not.toContain('goal:manage');
  });

  it('lets a Task run file evidence into its own verification round', () => {
    // On a device logged in as another member, the operation token is the only
    // identity that can reach the round its creator owns.
    expect(heteroOperationCapabilities('align the profile card', { taskId: 'task_1' })).toContain(
      'acceptance:evidence',
    );
  });

  it('lets a Task run put a card to its person', () => {
    const task = { channelsEnabled: true, taskId: 'task_1' };
    expect(heteroOperationCapabilities('report daily', task)).toContain('channel:decide');
    expect(heteroOperationCapabilities('report daily', { taskId: 'task_1' })).not.toContain(
      'channel:decide',
    );
    expect(heteroOperationCapabilities('hi', { ...task, agentSent: true })).not.toContain(
      'channel:decide',
    );
    expect(heteroOperationCapabilities('hi', { ...task, channel: true })).not.toContain(
      'channel:decide',
    );
  });

  it('lets a run the Task itself started read Channels, without the grants of a Channel run', () => {
    const task = { channelsEnabled: true, taskId: 'task_1', taskRun: true };
    const granted = heteroOperationCapabilities('report daily', task);
    expect(granted).toContain('channel:browse');
    expect(granted).not.toContain('channel:read');
    expect(granted).not.toContain('channel:message');
    for (const options of [
      { ...task, taskRun: false },
      { ...task, channelsEnabled: false },
      { ...task, taskId: undefined },
      { ...task, agentSent: true },
      { ...task, shareVisitor: true },
    ])
      expect(heteroOperationCapabilities('report daily', options)).not.toContain('channel:browse');
  });

  it('keeps acceptance evidence out of a run with no Task', () => {
    expect(heteroOperationCapabilities('fix the build', {})).not.toContain('acceptance:evidence');
  });

  it.each([
    ['an ordinary run', {}],
    ['a Task run', { taskId: 'task_1' }],
    ['a Channel dispatch', { channel: true }],
    ['a user turn', { userTurn: true }],
  ])('lets %s register its own Works', (_, options) => {
    expect(heteroOperationCapabilities('make the deck', options)).toContain('work:write');
  });

  it.each([
    ['an ordinary run', {}],
    ['a Task run', { taskId: 'task_1' }],
    ['a Channel dispatch', { channel: true }],
    ['a user turn', { userTurn: true }],
  ])('lets %s run its agent’s LobeHub tools', (_, options) => {
    expect(heteroOperationCapabilities('look up the issue', options)).toContain('tools:exec');
  });

  it('lets a turn the user sent in their own conversation ask them for keys on a card', () => {
    expect(heteroOperationCapabilities('deploy the worker', { userTurn: true })).toContain(
      'vault:request',
    );
  });

  it.each([
    ['an ordinary server-started run', {}],
    ['a Task run', { taskId: 'task_1', userTurn: true }],
    ['a Channel dispatch', { channel: true, userTurn: true }],
    ['a turn another agent or a bot user sent', { agentSent: true, userTurn: true }],
    ['a share visitor run', { shareVisitor: true, userTurn: true }],
  ])('keeps credential cards out of %s', (_, options) => {
    expect(heteroOperationCapabilities('deploy the worker', options)).not.toContain(
      'vault:request',
    );
  });
});

describe('heteroOperationCapabilities for a share visitor', () => {
  it.each([
    ['a /goal prompt', '/goal ship the report', { userTurn: true }],
    ['a task', 'do the step', { taskId: 'task_1', userTurn: true }],
    ['a chat turn', 'send tj a message', { userTurn: true }],
  ])('grants only the run callbacks and its own Works for %s', (_, prompt, options) => {
    expect(heteroOperationCapabilities(prompt, { ...options, shareVisitor: true })).toEqual([
      'hetero:ingest',
      'hetero:finish',
      'hetero:intervention:read',
      'work:write',
    ]);
  });

  it('lets a Channel run reach only the Agent’s owner, without reading or messaging Channels', () => {
    expect(
      heteroOperationCapabilities('tell your owner', { channel: true, shareVisitor: true }),
    ).toEqual([
      'hetero:ingest',
      'channel:owner',
      'hetero:finish',
      'hetero:intervention:read',
      'work:write',
    ]);
  });
});
