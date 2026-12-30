import { describe, expect, it } from 'vitest';

import { childKey, commandKey, directCommandId, hostCommandId } from './identity';
import { archiveRoot } from './traceDestination';

// Stored rows and recordings are found by these. A change loses them.
it('never changes the names of what is stored', () => {
  expect(commandKey({ userId: 'user' }, 'command')).toBe('3e73d6f8d0a4be63907da3a5c00312a1');
  expect(commandKey({ userId: 'user', workspaceId: 'team' }, 'command')).toBe(
    'e29a3c9afec661b4e41e305c1c07d8ed',
  );
  expect([childKey('dispatch'), childKey('dispatch', 1)]).toEqual([
    '1605f43e182c1c0a684b72fa7cfe5a38',
    'cfab1b8c1099129a85ca52f7b99a461b',
  ]);
  expect(hostCommandId({ kind: 'task', sourceId: 'source' }, 'agent')).toBe(
    'task:41cf6794ba4200b839c53531555f0f3998df4cbb01a4d5cb0b94e3ca5e23947d',
  );
  expect(hostCommandId({ kind: 'webhook', sourceId: 'source' }, 'agent')).toBe(
    'webhook:b8d4bf679826ea6fd3479d0e1234c8a235a0eb846440bdc17b998afc52799842',
  );
  expect(
    directCommandId({ commandId: 'command' }, 'agent', {
      visitorUserId: 'visitor',
      agentId: 'agent',
      shareId: 'share',
    }),
  ).toBe('share:da3ec35b43817e50b1377e2e4421f15aefaa1f283ace65307a8e812ccc8f1ceb');
  expect(
    archiveRoot(JSON.stringify([null, 'user']), 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef'),
  ).toBe(
    'agent-traces/v1/347e7780c05bce800b0f16a8e09eb15e0e1e59e909cadb2daf2d08c06adf8fc3/64b9cf889a18afcee0db439f21d54b441546428679d4adc6412e4b6a4acf2e81/',
  );
  expect(directCommandId({ clientIds: { userMessageId: 'msg_1' } }, 'agent')).toBe(
    'message:4266a2545d60eb105cd7cb3eb2fa3f05b3b157318f07e4607dfef634c258b237',
  );
});

// Clients released before the Go engine send no command, but name the message they send.
describe('a request without a command', () => {
  const clientIds = { assistantMessageId: 'msg_2', userMessageId: 'msg_1' };
  const visitor = { agentId: 'agent', shareId: 'share', visitorUserId: 'visitor' };

  it('is the same one when its message is sent again', () => {
    const first = directCommandId({ clientIds }, 'agent');
    expect(first).toBeTruthy();
    expect(directCommandId({ clientIds: { ...clientIds } }, 'agent')).toBe(first);
    expect(directCommandId({ clientIds: { userMessageId: 'msg_3' } }, 'agent')).not.toBe(first);
  });

  it('is another one for every agent that the message asks', () => {
    expect(directCommandId({ clientIds }, 'other')).not.toBe(
      directCommandId({ clientIds }, 'agent'),
    );
  });

  it('is a new one whenever it runs from a message that is already there', () => {
    for (const again of [{ parentMessageId: 'msg_1' }, { resume: true }])
      expect(directCommandId({ clientIds, ...again }, 'agent')).toBeUndefined();
    expect(directCommandId({}, 'agent')).toBeUndefined();
    expect(directCommandId({ clientIds: { topicId: 'tpc' } }, 'agent')).toBeUndefined();
  });

  it('belongs to its visitor, and never replaces a name of its own', () => {
    const id = directCommandId({ clientIds }, 'agent', visitor);
    expect(id).toMatch(/^share:/);
    expect(directCommandId({ clientIds }, 'agent', { ...visitor, visitorUserId: 'b' })).not.toBe(
      id,
    );
    expect(directCommandId({ clientIds, commandId: 'command' }, 'agent')).toBe('command');
    expect(
      directCommandId({ clientIds, turnSource: { kind: 'task', sourceId: 's' } as never }, 'agent'),
    ).toMatch(/^task:/);
  });
});
