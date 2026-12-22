import type { GatewayClient, ToolCallRequestMessage } from '@lobechat/device-gateway-client';
import { expect, it, vi } from 'vitest';

import { dispatchGatewayTool } from './gatewayToolDispatch';

it('binds a skill to a Go session and rejects incompatible, malformed and unbound requests', async () => {
  const invoke = vi.fn(async () => ({ success: true, content: 'completed' }));
  const client = { handlesLoopSkills: false };
  const run = (op: string | undefined, args: string, apiName = 'runCommand') =>
    dispatchGatewayTool(
      {
        operationId: op,
        requestId: 'req',
        type: 'tool_call_request',
        toolCall: { identifier: 'lobe-device-skill', arguments: args, apiName, type: 'tool' },
      } as ToolCallRequestMessage,
      client as unknown as GatewayClient,
      invoke,
      null,
    );
  const body = { command: 'pwd', sandbox: false, __loopSkill: [] };
  const args = JSON.stringify(body);
  await expect(run('op', args)).rejects.toThrow('Unsupported device skill');
  client.handlesLoopSkills = true;
  await expect(run(undefined, args)).rejects.toThrow('Unsupported device skill');
  await expect(run('op', args, 'readFile')).rejects.toThrow('Unsupported device skill');
  await expect(run('op', 'bad?signature=private')).rejects.toThrow(/^Invalid device skill\.$/);
  expect(invoke).not.toHaveBeenCalled();
  await expect(run('op', args)).resolves.toMatchObject({ success: true });
  expect(invoke).toHaveBeenCalledExactlyOnceWith('lobe-device-skill', 'runCommand', body);
});
