// @vitest-environment node
import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { issueLoopDeviceTicket, issueLoopGatewayTicket, issueLoopRequestTicket } from './tickets';
import { readTicket } from './tickets.testHelper';

vi.mock('@/envs/auth', async (original) =>
  (await import('./tickets.testHelper')).signsTickets(await original()),
);

/** What a ticket says besides when it was made. */
const said = async (...ticket: Parameters<typeof readTicket>) => {
  const { exp, iat, jti: _, ...claims } = await readTicket(...ticket);
  return { ...claims, seconds: exp! - iat! };
};

describe('tickets for the Go gateway', () => {
  it('lets a client follow all runs of its user', async () => {
    const ticket = await issueLoopGatewayTicket('alice');
    await expect(said(ticket, 'agent-runtime-browser')).resolves.toEqual({
      aud: 'urn:lobehub:agent-runtime:gateway',
      iss: 'urn:lobehub:internal',
      purpose: 'agent-runtime-browser',
      seconds: 300,
      sub: 'alice',
      view: 'owner',
    });
  });

  it('limits a visitor to one run, and names nobody else', async () => {
    const run = {
      operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      scope: 'visitor',
    } as const;
    await expect(
      said(await issueLoopGatewayTicket('visitor', run), 'agent-runtime-browser'),
    ).resolves.toEqual({
      aud: 'urn:lobehub:agent-runtime:gateway',
      iss: 'urn:lobehub:internal',
      operation_id: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      purpose: 'agent-runtime-browser',
      seconds: 300,
      sub: 'visitor',
      view: 'visitor',
    });
  });

  it('connects one device, and opens one terminal of a colleague', async () => {
    const own = await issueLoopDeviceTicket({ userId: 'alice' }, { deviceId: 'laptop' });
    const device = await readTicket(own.token, 'agent-runtime-device');
    expect(own.expiresAtMs).toBe(device.exp! * 1000);
    expect(device).toMatchObject({ device_id: 'laptop', sub: 'alice' });
    expect(Object.keys(device).sort()).toEqual(
      ['aud', 'device_id', 'exp', 'iat', 'iss', 'jti', 'purpose', 'sub'].sort(),
    );

    const shared = await issueLoopDeviceTicket(
      { userId: 'alice', workspaceId: 'team' },
      { deviceGrantRevision: 'a'.repeat(64), deviceId: 'laptop' },
      { access: 'write', terminalId: 'terminal' },
    );
    const terminal = await said(shared.token, 'agent-runtime-terminal');
    expect(terminal).toMatchObject({
      access: 'write',
      device_grant_revision: 'a'.repeat(64),
      device_id: 'laptop',
      device_workspace_id: 'team',
      seconds: 300,
      sub: 'alice',
      terminal_id: 'terminal',
    });
    // Other services take this for the rights of the whole workspace.
    expect(terminal).not.toHaveProperty('workspace_id');
  });

  it('is for exactly one request', async () => {
    const ask = () =>
      issueLoopRequestTicket({ userId: 'alice' }, { deviceId: 'laptop' }, '{"a":1}');
    const [one, two] = await Promise.all([ask(), ask()]);
    const claims = await readTicket(one, 'agent-runtime-terminal-rpc');
    expect(claims).toMatchObject({
      body_digest: createHash('sha256').update('{"a":1}').digest('hex'),
      device_id: 'laptop',
      sub: 'alice',
    });
    expect(claims.exp! - claims.iat!).toBe(30);
    expect((await readTicket(two, 'agent-runtime-terminal-rpc')).jti).not.toBe(claims.jti);
  });
});
