// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  RelayModelCallEventSchema,
  RelayModelCallRequestSchema,
} from '@lobechat/proto/agent-runtime/host';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { agentRuntimeHost } from './rpc';
import { hostService } from './service';

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn() }));
vi.mock('./service', () => ({ hostService: vi.fn() }));

useGoDeployment();

const lines: Record<string, unknown>[] = [];
beforeEach(() => {
  lines.length = 0;
  for (const level of ['error', 'info'] as const)
    vi.spyOn(console, level).mockImplementation((text) => void lines.push(JSON.parse(text)));
});
afterEach(() => vi.restoreAllMocks());

const event = (kind: object) => create(RelayModelCallEventSchema, { kind } as never);
const relay = async (source: () => AsyncGenerator<unknown>) => {
  vi.mocked(hostService).mockReturnValue({ relayModelCall: source } as never);
  const request = create(RelayModelCallRequestSchema, {
    attempt: 1,
    callId: 'op_go_1:0:c:1',
    payloadJson: '{"messages":["a secret"]}',
    turnId: 'op_go_1',
  });
  for await (const _ of agentRuntimeHost.relayModelCall(
    request,
    {} as never,
  ) as AsyncIterable<unknown>);
};

describe('the log line of a relayed model call', () => {
  it.each([
    ['completed', { case: 'end', value: {} }],
    ['failed', { case: 'failed', value: { errorJson: '"a secret"' } }],
    ['waits', { case: 'failed', value: { errorJson: '"a secret"', wait: {} } }],
  ])('says that it %s', async (outcome, kind) => {
    await relay(async function* () {
      yield event(kind);
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      callId: 'op_go_1:0:c:1',
      msg: 'A model call was relayed',
      operationId: 'op_go_1',
      outcome,
    });
    expect(JSON.stringify(lines)).not.toContain('secret');
  });

  it('names the run of a call this server could not relay', async () => {
    const relayed = relay(async function* () {
      yield event({ case: 'chunks', value: {} });
      throw new Error('a secret');
    });
    await expect(relayed).rejects.toThrow(
      new ConnectError('Agent service unavailable', Code.Unavailable),
    );
    expect(lines.map(({ msg, operationId, outcome }) => [msg, operationId, outcome])).toEqual([
      ['Cannot answer the engine', 'op_go_1', undefined],
      ['A model call was relayed', 'op_go_1', 'Unavailable'],
    ]);
    expect(JSON.stringify(lines)).not.toContain('secret');
  });
});
