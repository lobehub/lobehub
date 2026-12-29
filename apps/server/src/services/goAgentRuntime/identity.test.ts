import { expect, it } from 'vitest';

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
});
