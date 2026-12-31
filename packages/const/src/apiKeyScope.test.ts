import { describe, expect, it } from 'vitest';

import {
  API_KEY_SCOPES,
  explicitScopesBeyondIssuer,
  hasApiKeyScope,
  HETERO_CALLER_SCOPES,
  INTERNAL_API_KEY_SCOPES,
  isFullAccessApiKey,
  isValidApiKeyScope,
  normalizeApiKeyScopes,
  requiredApiKeyScopeForPermission,
  requiredApiKeyScopeForTrpc,
  TRPC_NAMESPACE_API_KEY_RULES,
  TRPC_PROCEDURE_EXTRA_SCOPES,
  TRPC_PROCEDURE_SCOPE_GRANTS,
} from './apiKeyScope';

describe('isValidApiKeyScope', () => {
  it('accepts every catalog scope and rejects unknown strings', () => {
    for (const scope of API_KEY_SCOPES) expect(isValidApiKeyScope(scope)).toBe(true);

    expect(isValidApiKeyScope('agent:admin')).toBe(false);
    expect(isValidApiKeyScope('')).toBe(false);
    expect(isValidApiKeyScope('billing:read')).toBe(false);
  });

  it('keeps running and publishing widgets apart from editing them', () => {
    expect(hasApiKeyScope(['widget:write'], 'widget:read')).toBe(true);
    expect(hasApiKeyScope(['widget:write'], 'widget:publish')).toBe(false);
    expect(hasApiKeyScope(['widget:publish'], 'widget:write')).toBe(false);
    expect(hasApiKeyScope(['project:write'], 'project:read')).toBe(true);
    expect(hasApiKeyScope(['dashboard:write'], 'dashboard:read')).toBe(true);
    expect(hasApiKeyScope(['agent:write'], 'project:write')).toBe(false);
    expect(isValidApiKeyScope('artifact:publish')).toBe(true);
    expect(hasApiKeyScope(['file:write'], 'artifact:publish')).toBe(false);
  });

  it('catalogs the document scopes, with write implying read', () => {
    expect(isValidApiKeyScope('document:read')).toBe(true);
    expect(isValidApiKeyScope('document:write')).toBe(true);
    expect(hasApiKeyScope(['document:write'], 'document:read')).toBe(true);
    expect(hasApiKeyScope(['knowledge:write'], 'document:read')).toBe(false);
  });
});

describe('internal scopes', () => {
  it('can never be issued to an API key', () => {
    for (const scope of INTERNAL_API_KEY_SCOPES) expect(isValidApiKeyScope(scope)).toBe(false);
  });

  it('gate the acceptance surfaces, which a caller token reaches and a restricted key does not', () => {
    for (const path of ['acceptance.accept', 'acceptanceComment.create', 'verify.uploadEvidence']) {
      expect(requiredApiKeyScopeForTrpc(path, 'mutation')).toEqual({
        scopes: ['acceptance:write'],
      });
    }
    expect(hasApiKeyScope([...HETERO_CALLER_SCOPES], 'acceptance:write')).toBe(true);
  });
});

const reaches = (scopes: readonly string[], path: string, type: 'mutation' | 'query'): boolean => {
  const decision = requiredApiKeyScopeForTrpc(path, type);
  return (
    'open' in decision ||
    ('scopes' in decision && decision.scopes.every((scope) => hasApiKeyScope([...scopes], scope)))
  );
};

describe('HETERO_CALLER_SCOPES', () => {
  it.each([
    ['workspace.delete', 'mutation'],
    ['apiKey.createApiKey', 'mutation'],
    ['oauthApp.rotateSecret', 'mutation'],
    ['accountDeletion.requestDeletion', 'mutation'],
    ['subscription.cancelSubscription', 'mutation'],
    // device reads beyond the list reach other devices' files, git state and terminals
    ['device.browseDirectory', 'query'],
    ['device.getGitBranchDiff', 'query'],
    ['device.readTerminal', 'mutation'],
    ['device.createTerminalSession', 'mutation'],
    ['device.removeDevice', 'mutation'],
    // the workspace-wide connect token names no device, so it would let a run
    // past the per-device operate check `device.mintDeviceExecToken` makes
    ['device.mintWorkspaceConnectToken', 'mutation'],
    // waking and the exec ticket are the only device writes a run may make;
    // renaming, sharing and visibility changes stay with the user
    ['device.updateDevice', 'mutation'],
    ['device.updateWorkspaceDevice', 'mutation'],
    ['device.setWorkspaceDeviceVisibility', 'mutation'],
    ['device.shareDeviceToWorkspace', 'mutation'],
    // Channels open only the caller's own emojis
    ['channel.list', 'query'],
    ['channel.sendMessage', 'mutation'],
    ['channel.toggleReaction', 'mutation'],
    // A run follows a turn as it follows any other run, and does nothing else to it here.
    ['goAgentRuntime.threadRun', 'query'],
    ['goAgentRuntime.previewContext', 'query'],
    ['goAgentRuntime.contextSummary', 'query'],
    ['goAgentRuntime.command', 'mutation'],
    ['goAgentRuntime.claim', 'mutation'],
    ['goAgentRuntime.receipt', 'mutation'],
    // Both open every run of the user, and one of them the whole account.
    ['aiAgent.issueGatewayUserToken', 'query'],
    ['aiAgent.refreshGatewayToken', 'query'],
  ] as const)('does not reach %s', (path, type) => {
    expect(reaches(HETERO_CALLER_SCOPES, path, type)).toBe(false);
  });

  /**
   * Regression: the agent guide sends device runs to `lh bot message`, `lh file`,
   * `lh trace op` and `lh agent run --device`, which the caller scopes refused.
   */
  it.each([
    ['botMessage.sendMessage', 'mutation'],
    ['botMessage.readMessages', 'query'],
    ['device.listDevices', 'query'],
    // `lh device wake`, before `lh device exec` on a sleeping cloud device
    ['device.wakeManagedDevice', 'mutation'],
    // `lh device exec` on a workspace device (the per-device exec ticket)
    ['device.mintDeviceExecToken', 'mutation'],
    ['device.mintDeviceRunContext', 'mutation'],
    ['device.mintHandCredentialTicket', 'mutation'],
    ['agentTrace.listOperations', 'query'],
    ['agentTrace.getSnapshotUrl', 'query'],
    // `lh artboard create|list|read|update|files`
    ['artboard.create', 'mutation'],
    ['artboard.list', 'query'],
    ['artboard.read', 'query'],
    ['artboard.update', 'mutation'],
    ['artboard.writeFiles', 'mutation'],
    ['artboard.prepareFileUploads', 'mutation'],
    ['artboard.readFile', 'query'],
    ['artboard.publish', 'mutation'],
    ['artboard.unpublish', 'mutation'],
    ['channel.emoji.create', 'mutation'],
    ['channel.emoji.createBatch', 'mutation'],
    ['channel.emoji.createPack', 'mutation'],
    ['channel.emoji.favorites', 'query'],
    ['channel.emoji.packs', 'query'],
    ['channel.emoji.remove', 'mutation'],
    ['file.createFile', 'mutation'],
    ['file.removeFile', 'mutation'],
    // `lh agent run` until the run ends, on either engine
    ['aiAgent.getOperationStreamHistory', 'query'],
    ['goAgentRuntime.view', 'query'],
    ['goAgentRuntime.ticket', 'query'],
  ] as const)('reaches %s', (path, type) => {
    expect(reaches(HETERO_CALLER_SCOPES, path, type)).toBe(true);
  });

  it.each([
    ['botMessage.sendMessage', 'mutation'],
    ['channel.emoji.create', 'mutation'],
    ['channel.emoji.createBatch', 'mutation'],
    ['channel.emoji.createPack', 'mutation'],
    ['channel.emoji.favorites', 'query'],
    ['channel.emoji.packs', 'query'],
    ['device.wakeManagedDevice', 'mutation'],
    ['device.mintDeviceExecToken', 'mutation'],
    ['device.mintDeviceRunContext', 'mutation'],
    ['device.mintHandCredentialTicket', 'mutation'],
    ['agentTrace.listOperations', 'query'],
    ['goAgentRuntime.threadRun', 'query'],
    ['goAgentRuntime.previewContext', 'query'],
    ['goAgentRuntime.contextSummary', 'query'],
    ['goAgentRuntime.command', 'mutation'],
    ['goAgentRuntime.claim', 'mutation'],
    ['goAgentRuntime.receipt', 'mutation'],
    ['artboard.list', 'query'],
    ['artboard.update', 'mutation'],
    ['artboard.publish', 'mutation'],
  ] as const)('keeps %s closed to a restricted key holding every issuable scope', (path, type) => {
    const issuable = API_KEY_SCOPES.filter((scope) => !isFullAccessApiKey([scope]));
    expect(reaches(issuable, path, type)).toBe(false);
  });

  // What a turn puts out is conversation content, and any key that may start one holds both.
  it('lets a key that reads agents and chats follow a turn, and no key with less', () => {
    for (const path of ['goAgentRuntime.view', 'goAgentRuntime.ticket']) {
      expect(reaches(['agent:read', 'chat:read'], path, 'query')).toBe(true);
      expect(reaches(['agent:write'], path, 'query')).toBe(false);
      expect(reaches(['chat:write', 'model:invoke'], path, 'query')).toBe(false);
    }
  });

  // `device:read` is issuable since the public devices API: a key holding it
  // lists devices over tRPC as it does over `GET /api/v1/devices`, and still
  // reaches nothing else in the device namespace.
  it('lets an issued device:read key list devices and nothing more', () => {
    expect(reaches(['device:read'], 'device.listDevices', 'query')).toBe(true);
    expect(reaches(['device:read'], 'device.browseDirectory', 'query')).toBe(false);
    expect(reaches(['device:read'], 'device.readTerminal', 'mutation')).toBe(false);
  });
});

describe('isFullAccessApiKey', () => {
  it('treats NULL (legacy) and ["*"] as full access', () => {
    expect(isFullAccessApiKey(null)).toBe(true);
    expect(isFullAccessApiKey(undefined)).toBe(true);
    expect(isFullAccessApiKey(['*'])).toBe(true);
    expect(isFullAccessApiKey(['agent:read', '*'])).toBe(true);
  });

  it('treats a restricted list as not full access', () => {
    expect(isFullAccessApiKey(['agent:read'])).toBe(false);
    expect(isFullAccessApiKey([])).toBe(false);
  });
});

describe('hasApiKeyScope', () => {
  it('write implies read', () => {
    expect(hasApiKeyScope(['chat:write'], 'chat:read')).toBe(true);
    expect(hasApiKeyScope(['chat:read'], 'chat:write')).toBe(false);
    expect(hasApiKeyScope(['mcp:write'], 'mcp:read')).toBe(true);
  });

  it('full access satisfies everything', () => {
    expect(hasApiKeyScope(null, 'model:invoke')).toBe(true);
    expect(hasApiKeyScope(['*'], 'model:invoke')).toBe(true);
  });

  it('does not cross domains', () => {
    expect(hasApiKeyScope(['agent:write'], 'chat:read')).toBe(false);
  });

  it('never grants device:operate through full access — only by naming it', () => {
    // legacy NULL keys, ['*'] keys and every other scope leave it out
    expect(hasApiKeyScope(null, 'device:operate')).toBe(false);
    expect(hasApiKeyScope(undefined, 'device:operate')).toBe(false);
    expect(hasApiKeyScope(['*'], 'device:operate')).toBe(false);
    expect(hasApiKeyScope(['device:read'], 'device:operate')).toBe(false);
    expect(
      hasApiKeyScope(
        API_KEY_SCOPES.filter((scope) => scope !== 'device:operate'),
        'device:operate',
      ),
    ).toBe(false);

    expect(hasApiKeyScope(['device:operate'], 'device:operate')).toBe(true);
    expect(hasApiKeyScope(['*', 'device:operate'], 'device:operate')).toBe(true);
    // full access still reads devices
    expect(hasApiKeyScope(['*'], 'device:read')).toBe(true);
  });
});

describe('explicitScopesBeyondIssuer', () => {
  it('names the explicit scopes a key would hand out without holding them', () => {
    expect(explicitScopesBeyondIssuer(['*', 'device:operate'], ['*'])).toEqual(['device:operate']);
    expect(explicitScopesBeyondIssuer(['device:operate'], null)).toEqual(['device:operate']);
    expect(explicitScopesBeyondIssuer(['device:operate'], ['*', 'device:operate'])).toEqual([]);
    // ordinary scopes are left to the existing narrowing rules
    expect(explicitScopesBeyondIssuer(['*', 'chat:write'], ['chat:read'])).toEqual([]);
    expect(explicitScopesBeyondIssuer(null, ['*'])).toEqual([]);
  });
});

describe('normalizeApiKeyScopes', () => {
  it('collapses full access but keeps the explicit scopes ticked beside it', () => {
    expect(normalizeApiKeyScopes(['*', 'chat:read'])).toEqual(['*']);
    expect(normalizeApiKeyScopes(['chat:read', '*', 'device:operate'])).toEqual([
      '*',
      'device:operate',
    ]);
    expect(normalizeApiKeyScopes(['chat:read', 'device:operate'])).toEqual([
      'chat:read',
      'device:operate',
    ]);
    expect(normalizeApiKeyScopes(null)).toBeNull();
    expect(normalizeApiKeyScopes(undefined)).toBeUndefined();
  });
});

describe('requiredApiKeyScopeForPermission', () => {
  it('maps resource actions to scope domains', () => {
    expect(requiredApiKeyScopeForPermission('agent:read')).toBe('agent:read');
    expect(requiredApiKeyScopeForPermission('agent:create')).toBe('agent:write');
    expect(requiredApiKeyScopeForPermission('session:update')).toBe('chat:write');
    expect(requiredApiKeyScopeForPermission('knowledge_base:read')).toBe('knowledge:read');
    expect(requiredApiKeyScopeForPermission('workspace_member:read')).toBe('workspace:read');
  });

  it('accepts scope-suffixed permission codes', () => {
    expect(requiredApiKeyScopeForPermission('agent:create:owner')).toBe('agent:write');
    expect(requiredApiKeyScopeForPermission('file:read:all')).toBe('file:read');
  });

  it('gives model invocation its own tier', () => {
    expect(requiredApiKeyScopeForPermission('ai_model:invoke')).toBe('model:invoke');
    expect(requiredApiKeyScopeForPermission('ai_model:read')).toBe('model:read');
  });

  it('blocks self-provisioning and privilege-escalation resources', () => {
    expect(requiredApiKeyScopeForPermission('api_key:create')).toBeNull();
    expect(requiredApiKeyScopeForPermission('rbac:role_update')).toBeNull();
    expect(requiredApiKeyScopeForPermission('workspace_role:create')).toBeNull();
  });

  it('blocks unknown resources (fail closed)', () => {
    expect(requiredApiKeyScopeForPermission('billing:read')).toBeNull();
    expect(requiredApiKeyScopeForPermission('malformed')).toBeNull();
  });
});

describe('requiredApiKeyScopeForTrpc', () => {
  it('derives read/write from operation type', () => {
    expect(requiredApiKeyScopeForTrpc('agent.getAgents', 'query')).toEqual({
      scopes: ['agent:read'],
    });
    expect(requiredApiKeyScopeForTrpc('agent.createAgent', 'mutation')).toEqual({
      scopes: ['agent:write'],
    });
    expect(requiredApiKeyScopeForTrpc('topic.getTopics', 'query')).toEqual({
      scopes: ['chat:read'],
    });
  });

  it('uses a single tier for money-burning namespaces', () => {
    expect(requiredApiKeyScopeForTrpc('aiChat.outputJSON', 'mutation')).toEqual({
      scopes: ['model:invoke'],
    });
    expect(requiredApiKeyScopeForTrpc('image.createImage', 'mutation')).toEqual({
      scopes: ['model:invoke'],
    });
  });

  it('stacks procedure-level extra scopes on the namespace rule', () => {
    expect(requiredApiKeyScopeForTrpc('agentDocument.generateSkillMeta', 'mutation')).toEqual({
      scopes: ['knowledge:write', 'model:invoke'],
    });
    // stateful chat procedures need chat:write on top of the model tier
    expect(requiredApiKeyScopeForTrpc('aiChat.sendMessageInServer', 'mutation')).toEqual({
      scopes: ['model:invoke', 'chat:write'],
    });
    // agent-run execution needs the full chat + model tier on top of agent:write
    expect(requiredApiKeyScopeForTrpc('aiAgent.execAgent', 'mutation')).toEqual({
      scopes: ['agent:write', 'chat:write', 'model:invoke'],
    });
    // a desktop-local run fee spends real balance, like the run entries
    for (const path of [
      'aiAgent.beginLocalHeteroRunFee',
      'aiAgent.finishLocalHeteroRunFee',
      'aiAgent.heartbeatLocalHeteroRun',
      'aiAgent.measureLocalHeteroRun',
    ]) {
      expect(requiredApiKeyScopeForTrpc(path, 'mutation')).toEqual({
        scopes: ['agent:write', 'chat:write', 'model:invoke'],
      });
    }
    // listing the queue reads conversation content
    expect(requiredApiKeyScopeForTrpc('agentSteerQueue.list', 'query')).toEqual({
      scopes: ['agent:read', 'chat:read'],
    });
    // a queued follow-up is a deferred agent run
    expect(requiredApiKeyScopeForTrpc('agentSteerQueue.append', 'mutation')).toEqual({
      scopes: ['agent:write', 'chat:write', 'model:invoke'],
    });
    // provider connectivity test sends a real model request
    expect(requiredApiKeyScopeForTrpc('aiProvider.checkProviderConnectivity', 'mutation')).toEqual({
      scopes: ['model:write', 'model:invoke'],
    });
    // MCP tool execution needs agent:write on top of the model tier
    expect(requiredApiKeyScopeForTrpc('mcp.callTool', 'mutation')).toEqual({
      scopes: ['model:invoke', 'agent:write'],
    });
    // onboarding generation triggers stack model:invoke on user:write
    expect(requiredApiKeyScopeForTrpc('user.startOnboardingUnderstanding', 'mutation')).toEqual({
      scopes: ['user:write', 'model:invoke'],
    });
    // sibling procedures in the namespace are untouched
    expect(requiredApiKeyScopeForTrpc('agentDocument.createDocument', 'mutation')).toEqual({
      scopes: ['knowledge:write'],
    });
  });

  it('enforces chat and model permissions on worktree turns that start a run', () => {
    for (const path of ['aiAgent.submitWorktreeTurn', 'aiAgent.retryWorktreeTurn']) {
      expect(requiredApiKeyScopeForTrpc(path, 'mutation')).toEqual({
        scopes: ['agent:write', 'chat:write', 'model:invoke'],
      });
    }
    expect(requiredApiKeyScopeForTrpc('aiAgent.cancelWorktreeTurn', 'mutation')).toEqual({
      scopes: ['agent:write', 'chat:write'],
    });
  });

  it('separates installing an account credential from managing the account', () => {
    // Reading and managing an agent's identity assets rides the agent domain…
    expect(requiredApiKeyScopeForTrpc('agentAccount.list', 'query')).toEqual({
      scopes: ['agent:read'],
    });
    expect(requiredApiKeyScopeForTrpc('agentAccount.create', 'mutation')).toEqual({
      scopes: ['agent:write'],
    });
    expect(requiredApiKeyScopeForTrpc('agentAccount.provision', 'mutation')).toEqual({
      scopes: ['agent:write'],
    });
    expect(requiredApiKeyScopeForTrpc('agentAccount.revoke', 'mutation')).toEqual({
      scopes: ['agent:write'],
    });

    // …but installing a credential adds the dedicated high-risk tier: a key
    // that may manage the agent's accounts still cannot write a password.
    expect(requiredApiKeyScopeForTrpc('agentAccount.setCredential', 'mutation')).toEqual({
      scopes: ['agent:write', 'agent:credential:write'],
    });
  });

  it('requires agent:transfer on top of agent:write to transfer over tRPC', () => {
    for (const path of ['agent.transferAgent', 'agent.transferAgents', 'group.transferGroup']) {
      expect(requiredApiKeyScopeForTrpc(path, 'mutation')).toEqual({
        scopes: ['agent:write', 'agent:transfer'],
      });
    }
    // other agent writes stay on plain agent:write
    expect(requiredApiKeyScopeForTrpc('agent.updateAgentPinned', 'mutation')).toEqual({
      scopes: ['agent:write'],
    });
  });

  it('blocks sensitive namespaces for restricted keys', () => {
    expect(requiredApiKeyScopeForTrpc('apiKey.createApiKey', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('subscription.getSubscription', 'query')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('topUp.createCheckout', 'mutation')).toEqual({
      blocked: true,
    });
  });

  it('blocks the write half when only read is granted to the namespace', () => {
    expect(requiredApiKeyScopeForTrpc('workspaceMember.list', 'query')).toEqual({
      scopes: ['workspace:read'],
    });
    expect(requiredApiKeyScopeForTrpc('workspaceMember.remove', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('usage.findByMonth', 'query')).toEqual({
      scopes: ['usage:read'],
    });
    expect(requiredApiKeyScopeForTrpc('usage.reset', 'mutation')).toEqual({ blocked: true });
  });

  it('opens a granted procedure without opening the rest of its namespace half', () => {
    expect(requiredApiKeyScopeForTrpc('workspaceMember.updateProfile', 'mutation')).toEqual({
      scopes: ['workspace:write'],
    });
    expect(requiredApiKeyScopeForTrpc('workspaceMember.updateRole', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('workspaceMember.invite', 'mutation')).toEqual({
      blocked: true,
    });
  });

  it('opens the editors of files to whoever may read and write files', () => {
    const [read, write] = (['query', 'mutation'] as const).map((type) =>
      requiredApiKeyScopeForTrpc('fileEditor.slides.cli.edit', type),
    );
    expect(read).toEqual({ scopes: ['file:read'] });
    expect(write).toEqual({ scopes: ['file:write'] });
    // The `lh` of an Agent run.
    expect(hasApiKeyScope([...HETERO_CALLER_SCOPES], 'file:write')).toBe(true);
  });

  it('opens the databases of an agent to its runs and to no restricted key', () => {
    const [read, write] = (['query', 'mutation'] as const).map((type) =>
      requiredApiKeyScopeForTrpc('agentDatabase.cli.query', type),
    );
    expect(read).toEqual({ scopes: ['database:read'] });
    expect(write).toEqual({ scopes: ['database:write'] });
    expect(hasApiKeyScope([...HETERO_CALLER_SCOPES], 'database:read')).toBe(true);
    expect(hasApiKeyScope([...HETERO_CALLER_SCOPES], 'database:write')).toBe(true);
    expect(isValidApiKeyScope('database:read')).toBe(false);
  });

  it('blocks sensitive nested sub-surfaces regardless of the parent namespace', () => {
    expect(requiredApiKeyScopeForTrpc('market.creds.list', 'query')).toEqual({ blocked: true });
    expect(requiredApiKeyScopeForTrpc('market.creds.createKV', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.oidc.getToken', 'query')).toEqual({ blocked: true });
    // LobeHub Skill connections run tools on, and manage, linked third-party accounts
    expect(requiredApiKeyScopeForTrpc('market.connectCallTool', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.connectRevoke', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.connectRefresh', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.connectListConnections', 'query')).toEqual({
      blocked: true,
    });
    // Market MCP publisher & GitHub-binding management: account-level publisher authority
    expect(requiredApiKeyScopeForTrpc('market.mcp.listOwnPlugins', 'query')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.mcp.publishPlugin', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.mcp.publishPluginVersion', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.mcp.updatePluginStatus', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.mcp.deletePlugin', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.mcp.authorizeGithub', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('market.mcp.revokeGithub', 'mutation')).toEqual({
      blocked: true,
    });
    // gateway token minting: a restricted key must never obtain a user JWT
    // that `oidcAuth` would accept as unscoped auth
    expect(requiredApiKeyScopeForTrpc('aiAgent.refreshGatewayToken', 'query')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('aiAgent.issueGatewayUserToken', 'query')).toEqual({
      blocked: true,
    });
    // the GitHub picker reads the connected account through its OAuth grant
    expect(requiredApiKeyScopeForTrpc('environment.listGithubRepositories', 'query')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('environment.listGithubBranches', 'query')).toEqual({
      blocked: true,
    });
    // publishing exposes what an environment's directories captured on the drive
    expect(requiredApiKeyScopeForTrpc('environment.setEnvironmentVisibility', 'mutation')).toEqual({
      blocked: true,
    });
    expect(requiredApiKeyScopeForTrpc('environment.updateEnvironment', 'mutation')).toEqual({
      scopes: ['agent:write'],
    });
    expect(requiredApiKeyScopeForTrpc('environment.listEnvironments', 'query')).toEqual({
      scopes: ['agent:read'],
    });
    // the rest of the market surface keeps its agent scopes
    expect(requiredApiKeyScopeForTrpc('market.getAgentsByPlugin', 'query')).toEqual({
      scopes: ['agent:read'],
    });
  });

  it('fails closed on unknown namespaces', () => {
    expect(requiredApiKeyScopeForTrpc('brandNewRouter.doThing', 'mutation')).toEqual({
      blocked: true,
    });
  });

  it.each(['pending', 'resolve', 'beginProducer', 'producerResult', 'legacyRequest'])(
    'keeps MCP human interaction %s unavailable to restricted keys',
    (procedure) => {
      expect(
        requiredApiKeyScopeForTrpc(
          `mcpElicitation.${procedure}`,
          procedure === 'pending' ? 'query' : 'mutation',
        ),
      ).toEqual({ blocked: true });
    },
  );
  it('categorizes credential-backed webhook management as blocked for restricted keys', () => {
    for (const [procedure, type] of [
      ['list', 'query'],
      ['check', 'mutation'],
      ['delete', 'mutation'],
    ] as const) {
      expect(requiredApiKeyScopeForTrpc(`inboundWebhook.${procedure}`, type)).toEqual({
        blocked: true,
      });
    }
  });

  it('keeps bootstrap namespaces open', () => {
    expect(requiredApiKeyScopeForTrpc('healthcheck', 'query')).toEqual({ open: true });
    expect(requiredApiKeyScopeForTrpc('config.getGlobalConfig', 'query')).toEqual({ open: true });
  });

  it('every rule references catalog or internal scopes only', () => {
    const known = (scope: string) =>
      isValidApiKeyScope(scope) || (INTERNAL_API_KEY_SCOPES as readonly string[]).includes(scope);

    for (const rule of Object.values(TRPC_NAMESPACE_API_KEY_RULES)) {
      if (rule === 'open' || rule === 'blocked') continue;
      if ('any' in rule) {
        expect(known(rule.any)).toBe(true);
        continue;
      }
      if (rule.read) expect(known(rule.read)).toBe(true);
      if (rule.write) expect(known(rule.write)).toBe(true);
    }
  });

  it('every scope grant targets a registered, non-blocked namespace and a catalog scope', () => {
    for (const [path, scope] of Object.entries(TRPC_PROCEDURE_SCOPE_GRANTS)) {
      const rule = TRPC_NAMESPACE_API_KEY_RULES[path.split('.')[0]];
      expect(rule).toBeDefined();
      expect(rule).not.toBe('blocked');
      expect(
        isValidApiKeyScope(scope) || (INTERNAL_API_KEY_SCOPES as readonly string[]).includes(scope),
      ).toBe(true);
    }
  });

  it('every extra-scope path targets a registered namespace and catalog scopes', () => {
    for (const [path, scopes] of Object.entries(TRPC_PROCEDURE_EXTRA_SCOPES)) {
      const namespace = path.split('.')[0];
      expect(TRPC_NAMESPACE_API_KEY_RULES[namespace]).toBeDefined();
      expect(scopes.length).toBeGreaterThan(0);
      for (const scope of scopes) expect(isValidApiKeyScope(scope)).toBe(true);
    }
  });
});
