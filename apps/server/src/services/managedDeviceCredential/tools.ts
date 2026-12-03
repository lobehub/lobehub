import { CredsApiName, CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { formatCommandResult } from '@lobechat/prompts/fileSystem';
import type { UserInterventionConfig } from '@lobechat/types';
import { z } from 'zod';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { deviceGateway } from '@/server/services/deviceGateway';
import { resolveContentWorkspaceId } from '@/server/services/toolExecution/serverRuntimes/resolveWorkspaceScope';
import type { ToolExecutionContext } from '@/server/services/toolExecution/types';

import { credentialReference, findApprovedCredential } from './approval';
import { findManagedCredentialOperation, issueManagedCredentialCommand } from './command';
import { lookupManagedCredential } from './market';

const fail = (message: string) => ({
  content: message,
  error: { kind: 'stop', message, type: 'ManagedCredentialUnavailable' },
  success: false,
});

// Only a user-selected target (no auto-switching). Presence is checked on dispatch;
// a metadata question never starts or contacts the device.
const target = async (ctx: ToolExecutionContext) => {
  const {
    activeDeviceId: deviceId,
    executionPlan: plan,
    operationId,
    serverDB: db,
    topicId,
    userId,
  } = ctx;
  if (
    !db ||
    !userId ||
    !deviceId ||
    !topicId ||
    !operationId ||
    ctx.agentShareVisitor ||
    !ctx.enabledToolIds?.includes(CredsIdentifier) ||
    plan?.target !== 'device' ||
    (plan.kind !== 'device' && plan.kind !== 'device-wakeable') ||
    plan.deviceId !== deviceId
  )
    return;
  const workspaceId = await resolveContentWorkspaceId(ctx);
  if (
    (workspaceId && ctx.activeDeviceScope === 'personal') ||
    (!workspaceId && ctx.activeDeviceScope === 'workspace')
  )
    return;
  const operation = await findManagedCredentialOperation(db, {
    deviceId,
    operationId,
    topicId,
    userId,
    workspaceId,
  });
  if (!operation) return;
  return { address: { deviceId, userId, workspaceId }, db, operation, operationId, topicId };
};

const AUTHORIZE_TOOL_KEY = `${CredsIdentifier}/${CredsApiName.authorizeDeviceCredential}`;

/**
 * Whether the run's approval policy covers this call without a person: the rule
 * the runtime gate applies to a `required` tool (auto-run and headless skip the
 * card, and so does a tool the user put on the allow list). The gate decides
 * whether the card is shown; deriving it again here keeps a call that reached
 * the tool any other way from granting itself a credential.
 */
const coveredByApprovalPolicy = (config?: UserInterventionConfig) =>
  config?.approvalMode === 'auto-run' ||
  config?.approvalMode === 'headless' ||
  config?.allowList?.includes(AUTHORIZE_TOOL_KEY) === true;

const unsupported =
  'Select a managed cloud computer in the same space with Credentials enabled. Self-connected devices cannot receive saved credentials.';

export async function checkDeviceCredential(ctx: ToolExecutionContext, args: { key: string }) {
  try {
    const selected = await target(ctx);
    if (!selected) return fail(unsupported);
    const { deviceId, userId, workspaceId } = selected.address;
    const cred = await lookupManagedCredential(userId, workspaceId, args.key);
    if (!cred) return fail('No eligible environment credential was found in this space.');
    const ref = {
      credentialId: cred.id,
      deviceId,
      key: cred.key,
      workspaceId: workspaceId ?? null,
    };
    const fields = cred.envNames?.length ? ` Environment names: ${cred.envNames.join(', ')}.` : '';
    return {
      content: `Found an eligible credential in this space. The device was not contacted and the credential was not injected or tested.${fields} Approval reference: ${JSON.stringify(ref)}`,
      state: ref,
      success: true,
    };
  } catch {
    return fail('Could not check managed credential availability.');
  }
}

export async function authorizeDeviceCredential(ctx: ToolExecutionContext, args: unknown) {
  try {
    const ref = credentialReference.parse(args);
    const selected = await target(ctx);
    if (!selected) return fail(unsupported);
    const { address, db, operation, operationId } = selected;
    const grant = findApprovedCredential(operation.metadata, { ...address, key: ref.key });
    const denied = 'This run has no matching approval.';
    if (grant) {
      if (
        grant.deviceId !== ref.deviceId ||
        grant.workspaceId !== ref.workspaceId ||
        grant.credentialId !== ref.credentialId
      )
        return fail(denied);
    } else {
      if (!coveredByApprovalPolicy(ctx.userInterventionConfig)) return fail(denied);
      // Nobody reviewed this reference on a card, so it is only the model's
      // arguments: grant it only if it is exactly what the lookup resolves for
      // the selected computer and space right now.
      if (ref.deviceId !== address.deviceId || ref.workspaceId !== (address.workspaceId ?? null))
        return fail(denied);
      const cred = await lookupManagedCredential(address.userId, address.workspaceId, ref.key);
      if (cred?.id !== ref.credentialId) return fail(denied);
      const recorded = await new AgentOperationModel(
        db,
        address.userId,
        address.workspaceId,
      ).appendMetadataItem(operationId, 'managedCredentialApprovals', ref);
      if (!recorded) return fail(denied);
    }
    return {
      content: `Approved for this run on ${ref.deviceId}. Use runCommand with credentialKey=${JSON.stringify(ref.key)} only for commands that need it.`,
      success: true,
    };
  } catch {
    return fail('Could not confirm managed credential approval.');
  }
}

const commandArgs = z.strictObject({
  command: z.string().min(1).max(32_768),
  credentialKey: z.string().min(1).max(100),
  description: z.string().optional(),
  run_in_background: z.literal(false).optional(),
});

export async function runWithDeviceCredential(ctx: ToolExecutionContext, args: unknown) {
  const parsed = commandArgs.safeParse(args);
  if (!parsed.success)
    return fail(
      'Use a foreground command with credentialKey and no additional environment, timeout or execution options.',
    );
  try {
    const selected = await target(ctx);
    if (!selected) return fail(unsupported);
    const { command, credentialKey: key } = parsed.data;
    const grant = findApprovedCredential(selected.operation.metadata, { ...selected.address, key });
    if (!grant)
      return fail(
        'Request authorization for this credential on the selected managed computer first.',
      );
    const ticket = await issueManagedCredentialCommand({
      ...selected.address,
      command,
      credentialId: grant.credentialId,
      cwd: ctx.workingDirectory,
      key,
      operationId: selected.operationId,
      sandbox: ctx.localSandbox === true,
      sandboxNetwork: ctx.localSandboxNetwork === true,
      topicId: selected.topicId,
    });
    const result = await deviceGateway.runManagedCredentialCommand(selected.address, ticket);
    if (!result)
      return fail(
        'The managed computer did not return a result. Do not retry automatically or fall back to another device.',
      );
    const { exitCode, stderr, stdout, success } = result;
    const content = formatCommandResult({ exitCode, stderr, stdout, success });
    return {
      content,
      ...(!success && {
        error: {
          kind: 'stop',
          message: 'Managed credential command failed',
          type: 'CommandFailed',
        },
      }),
      state: { exitCode, isBackground: false, stderr, stdout, success },
      success,
    };
  } catch {
    return fail('Managed credential command unavailable. No fallback was attempted.');
  }
}
