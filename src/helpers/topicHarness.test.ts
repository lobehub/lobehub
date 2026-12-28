import { describe, expect, it } from 'vitest';

import { goCommand, isGoOperation, routesThroughGo } from './topicHarness';

const deployed = { goAgentGatewayUrl: 'https://go.example' };

describe('routesThroughGo', () => {
  it('uses the agent default only for new topics', () => {
    expect(routesThroughGo(deployed, null, undefined)).toBe(false);
    expect(routesThroughGo(deployed, null, undefined, 'go-v1')).toBe(true);
    expect(routesThroughGo(deployed, 'old', undefined, 'go-v1')).toBe(false);
    expect(routesThroughGo(deployed, 'old', 'legacy', 'go-v1')).toBe(false);
  });

  it('keeps a bound topic, whatever the agent says now', () => {
    expect(routesThroughGo(deployed, 'bound', 'go-v1', 'legacy')).toBe(true);
    expect(routesThroughGo(deployed, 'bound', 'go-v1')).toBe(true);
  });

  it.each([undefined, {}, { goAgentGatewayUrl: '' }])(
    'runs everything on the previous engine where Go is not deployed: %j',
    (config) => {
      expect(routesThroughGo(config, 'bound', 'go-v1', 'go-v1')).toBe(false);
      expect(routesThroughGo(config, null, undefined, 'go-v1')).toBe(false);
    },
  );
});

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
