// @vitest-environment node
import { describeParity, type Scenario } from './parity';

const DEVICE = 'device-1';
const WORKSPACE = 'workspace-1';
const SITE = 'urn:lobehub:site:psite_7f3k9q2mAbCd:https%3A%2F%2Ffieldnotes.app';

const grant = {
  apiName: 'read',
  assistantMessageId: 'msg_1',
  deviceId: DEVICE,
  identifier: 'files',
  operationId: 'op_1',
  toolCallId: 'call_1',
  userId: 'user_a',
  workspaceId: WORKSPACE,
};

const scenarios: Record<string, Scenario> = {
  'agent runs': async ({ call }) => {
    const plain = await call('smallest', ({ internalTokens }) =>
      internalTokens.signHeteroOperationJWT({
        capabilities: ['hetero:ingest'],
        operationId: 'op_1',
        userId: 'user_a',
      }),
    );
    const full = await call('with everything', ({ internalTokens }) =>
      internalTokens.signHeteroOperationJWT({
        capabilities: ['model:relay', 'model:invoke'],
        deviceId: DEVICE,
        expiresIn: '24h',
        model: 'model-1',
        operationId: 'op_1',
        providerId: 'provider-1',
        userId: 'user_a',
        workspaceId: WORKSPACE,
      }),
    );
    for (const token of [plain, full, 'nonsense'])
      await call('accept', ({ internalTokens }) =>
        internalTokens.validateHeteroOperationJWT(token),
      );
  },
  'calls inside the main service': async ({ call }) => {
    const token = await call('sign', ({ internalTokens }) => internalTokens.signInternalJWT());
    await call('accept', ({ internalTokens }) => internalTokens.validateInternalJWT(token));
    await call('not a run', ({ internalTokens }) =>
      internalTokens.validateHeteroOperationJWT(token),
    );
  },
  'devices': async ({ call }) => {
    await call('workspace', ({ internalTokens }) =>
      internalTokens.signWorkspaceDeviceToken(WORKSPACE),
    );
    for (const viewerName of [undefined, 'Mia'])
      await call('stream', ({ internalTokens }) =>
        internalTokens.signDeviceStreamToken({
          access: 'view',
          deviceId: DEVICE,
          grantExpiresAt: new Date(Date.now() + 3_600_000),
          grantId: 'grant-0001',
          ownerId: 'user_b',
          userId: 'user_a',
          viewerName,
        }),
      );
    for (const target of [{}, { workspaceId: WORKSPACE }]) {
      const { token } = await call('managed', ({ internalTokens }) =>
        internalTokens.signManagedDeviceToken({
          deviceId: DEVICE,
          expiresIn: 3600,
          sub: target.workspaceId ?? 'user_a',
          ...target,
        }),
      );
      await call('accept', ({ internalTokens }) => internalTokens.validateManagedDeviceJWT(token));
      await call('exec', ({ internalTokens }) =>
        internalTokens.signDeviceExecToken({ deviceId: DEVICE, userId: 'user_a', ...target }),
      );
      await call('tunnel', ({ internalTokens }) =>
        internalTokens.signTunnelAccessToken({ userId: 'user_a', ...target }),
      );
    }
  },
  'gateway of Agent Runtime': async ({ call }) => {
    const device = { device_id: DEVICE };
    const shared = {
      ...device,
      device_grant_revision: 'b'.repeat(64),
      device_workspace_id: WORKSPACE,
    };
    const request = { ...shared, body_digest: 'a'.repeat(64), device_owner_id: 'user_b' };
    const terminal = { ...shared, access: 'write', terminal_id: 'terminal-1' };
    for (const [type, expires, claims] of [
      ['agent-runtime-browser', '5m', { view: 'owner' }],
      ['agent-runtime-browser', '5m', { operation_id: 'op_1', view: 'visitor' }],
      ['agent-runtime-device', '5m', device],
      ['agent-runtime-terminal', '5m', terminal],
      ['agent-runtime-terminal-rpc', '30s', request],
      ['agent-runtime-file-version', '30s', request],
      ['api-ticket', '5m', {}],
    ] as const) {
      const token = await call(type, ({ issueToken }) =>
        issueToken(type, { claims, expires, subject: 'user_a' }),
      );
      await call('not a login', ({ loginTokens }) =>
        loginTokens.validateOIDCJWT(token).then(
          () => 'accepted',
          (error) => error.message,
        ),
      );
    }
  },
  'results of MCP calls': async ({ call }) => {
    for (const minutes of [5, 60]) {
      const token = await call('sign', ({ internalTokens }) =>
        internalTokens.signMcpDeviceGrant(grant, Date.now() + minutes * 60_000),
      );
      await call('accept', ({ internalTokens }) => internalTokens.validateMcpDeviceGrant(token));
    }
  },
  'reviews through the browser extension': async ({ call }) => {
    for (const resource of [SITE, 'urn:lobehub:acceptance:acc_1']) {
      const { token } = await call('sign', ({ loginTokens }) =>
        loginTokens.signAcceptanceReviewToken({ resource, userId: 'user_a' }),
      );
      await call('accept', ({ loginTokens }) => loginTokens.verifyAcceptanceReviewJWT(token));
    }
  },
  'sandboxes': async ({ call }) => {
    const token = await call('sign', ({ internalTokens }) => internalTokens.signUserJWT('user_a'));
    await call('for a run', ({ internalTokens }) =>
      internalTokens.signUserJWT('user_a', '4h', { channelPostOperationId: 'op_1' }),
    );
    await call('accept', ({ loginTokens }) => loginTokens.validateOIDCJWT(token));
  },
};

// Whole minutes are compared as a distance from now.
describeParity('internal tokens', scenarios, { env: { INTERNAL_JWT_EXPIRATION: '1m' } });
