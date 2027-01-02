import { describe, expect, it } from 'vitest';

import { goCommand, isGoOperation } from './topicHarness';

const deployed = { goAgentGatewayUrl: 'https://go.example' };

describe('goCommand', () => {
  it('identifies the request where Go may answer it', () => {
    expect(goCommand(deployed, 'message-1')).toEqual({
      clientCapabilities: ['go-v1'],
      commandId: 'message-1',
    });
    expect(goCommand(deployed, undefined)?.commandId).toBeTruthy();
  });

  it('adds nothing to a request of the previous engine', () => {
    expect(goCommand({}, 'message-1')).toBeUndefined();
  });
});

it('tells the runs of Go by their id', () => {
  expect(isGoOperation('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef')).toBe(true);
  expect(isGoOperation('op_1')).toBe(false);
  expect(isGoOperation(undefined)).toBe(false);
});
