import { CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { formatCommandResult } from '@lobechat/prompts/fileSystem';
import { z } from 'zod';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { deviceGateway } from '@/server/services/deviceGateway';
import { resolveContentWorkspaceId } from '@/server/services/toolExecution/serverRuntimes/resolveWorkspaceScope';
import type { ToolExecutionContext } from '@/server/services/toolExecution/types';

import { credentialReference, findApprovedCredential } from './approval';
import {
  type CredentialCommandComputer,
  issueDeviceCredentialCommand,
  ManagedComputerOfflineError,
  type ManagedCredentialUnavailableReason,
  resolveManagedCredentialOperation,
} from './command';
import { lookupManagedCredential, lookupOwnFileCredential } from './market';
import { isOwnCredential } from './ownership';
import { coveredByApprovalPolicy } from './policy';
import { credentialSource } from './source';

const fail = (message: string) => ({
  content: message,
  error: { kind: 'stop', message, type: 'ManagedCredentialUnavailable' },
  success: false,
});

type TargetUnavailableReason =
  ManagedCredentialUnavailableReason | 'disabled' | 'notOnDevice' | 'scope' | 'visitor';

// One actionable line per reason: a generic "select a managed computer" sends the
// model off to work around a computer that is in fact managed.
const UNAVAILABLE: Record<TargetUnavailableReason, string> = {
  device:
    "The selected computer cannot receive saved credentials. Only a managed cloud computer in this space or a self-connected device you enrolled yourself can receive them; another member's self-connected device cannot.",
  disabled:
    'The Credentials tool is not enabled for this agent, so this run cannot use saved credentials.',
  notOnDevice:
    'This run does not execute commands on a selected computer. Select a managed cloud computer or one of your own connected devices to use saved credentials there.',
  run: 'This run can no longer use saved credentials on the selected computer: it has ended, or it belongs to another conversation or space. Ask in a new message to start a new run.',
  scope:
    'The selected computer belongs to a different space than this conversation. Select a managed cloud computer in the same space or one of your own connected devices.',
  service: 'Managed cloud computers are unavailable right now. Try again later.',
  visitor: 'Saved credentials are not available to visitors of a shared agent.',
};

const lookupForComputer = async (
  computer: CredentialCommandComputer,
  userId: string,
  workspaceId: string | undefined,
  key: string,
  scope: { includePrivate?: boolean },
) => {
  const envCred = await lookupManagedCredential(userId, workspaceId, key, scope);
  if (envCred) return envCred;
  if (computer === 'own') {
    return await lookupOwnFileCredential(userId, workspaceId, key, scope);
  }
  return null;
};

// Only a user-selected target (no auto-switching). Presence is checked on dispatch;
// a metadata question never starts or contacts the device.
const target = async (ctx: ToolExecutionContext) => {
  const {
    activeDeviceId: deviceId,
    activeDeviceScope: deviceScope,
    executionPlan: plan,
    operationId,
    serverDB: db,
    topicId,
    userId,
  } = ctx;
  const unavailable = (reason: TargetUnavailableReason) => ({ reason }) as const;
  if (ctx.agentShareVisitor) return unavailable('visitor');
  if (!db || !userId || !topicId || !operationId) return unavailable('run');
  if (!ctx.enabledToolIds?.includes(CredsIdentifier)) return unavailable('disabled');
  if (
    !deviceId ||
    plan?.target !== 'device' ||
    (plan.kind !== 'device' && plan.kind !== 'device-wakeable') ||
    plan.deviceId !== deviceId
  )
    return unavailable('notOnDevice');
  const workspaceId = await resolveContentWorkspaceId(ctx);
  if (!workspaceId && deviceScope === 'workspace') return unavailable('scope');
  const found = await resolveManagedCredentialOperation(db, {
    deviceId,
    deviceScope,
    operationId,
    topicId,
    userId,
    workspaceId,
  });
  if ('reason' in found) return unavailable(found.reason);
  return {
    address: { deviceId, userId, workspaceId },
    computer: found.computer,
    db,
    deviceScope,
    deviceWorkspaceId: found.deviceWorkspaceId,
    operation: found.operation,
    operationId,
    topicId,
  };
};

export async function checkDeviceCredential(ctx: ToolExecutionContext, args: { key: string }) {
  try {
    const selected = await target(ctx);
    if ('reason' in selected) return fail(UNAVAILABLE[selected.reason]);
    const { deviceId, userId, workspaceId } = selected.address;
    const missing = 'No eligible environment credential was found in this space.';
    const source = await credentialSource(selected.operation.metadata, {
      key: args.key,
      operationId: selected.operationId,
      record: false,
      userId,
      workspaceId,
    });
    if (!source) return fail(missing);
    if (selected.computer === 'own' && source.userId !== userId) {
      return fail(
        'Only your own personal or private vault credentials can be delivered to your self-connected device.',
      );
    }
    const cred = await lookupForComputer(
      selected.computer,
      source.userId,
      workspaceId,
      args.key,
      source,
    );
    // A vault pinned to one credential resolves to that credential and no other.
    if (!cred || (source.credentialId !== undefined && cred.id !== source.credentialId))
      return fail(missing);
    if (
      selected.computer === 'own' &&
      !(await isOwnCredential({ credentialId: cred.id, userId, workspaceId }))
    ) {
      return fail(
        'Only your own personal or private vault credentials can be delivered to your self-connected device.',
      );
    }
    const ref = {
      credentialId: cred.id,
      deviceId,
      key: cred.key,
      workspaceId: workspaceId ?? null,
    };
    const fields =
      'envNames' in cred && cred.envNames?.length
        ? ` Environment names: ${cred.envNames.join(', ')}.`
        : 'fileName' in cred && cred.fileName
          ? ` File: ${cred.fileName} (staged in a protected directory for the command and removed afterwards).`
          : '';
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
    if ('reason' in selected) return fail(UNAVAILABLE[selected.reason]);
    const { address, computer, db, operation, operationId, topicId } = selected;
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
      const run = {
        ...address,
        db,
        key: ref.key,
        metadata: operation.metadata,
        parentOperationId: operation.parentOperationId,
        topicId,
        trigger: operation.trigger,
      };
      if (!(await coveredByApprovalPolicy(ctx, run))) return fail(denied);
      // Nobody reviewed this reference on a card, so it is only the model's
      // arguments: grant it only if it is exactly what the lookup resolves for
      // the selected computer and space right now.
      if (ref.deviceId !== address.deviceId || ref.workspaceId !== (address.workspaceId ?? null))
        return fail(denied);
      const source = await credentialSource(operation.metadata, {
        key: ref.key,
        operationId,
        record: true,
        userId: address.userId,
        workspaceId: address.workspaceId,
      });
      if (!source || (computer === 'own' && source.userId !== address.userId)) return fail(denied);
      const cred = await lookupForComputer(
        computer,
        source.userId,
        address.workspaceId,
        ref.key,
        source,
      );
      if (cred?.id !== ref.credentialId) return fail(denied);
      // A vault pinned to one credential resolves to that credential and no other.
      if (source.credentialId !== undefined && cred.id !== source.credentialId) return fail(denied);
      if (
        computer === 'own' &&
        !(await isOwnCredential({
          credentialId: cred.id,
          userId: address.userId,
          workspaceId: address.workspaceId,
        }))
      )
        return fail(denied);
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

// Why the computer returned no exit code. The code comes from the device, or from
// `classifyCredentialCommandFailure` when it never answered, so only these texts
// reach the model, never the device's own words.
const NO_RESULT = new Map<string | undefined, string>([
  [
    'isolation',
    'this computer cannot isolate a command that uses a saved credential, so the command was not started. The credential itself is fine and retrying will not help. Tell the user this computer needs a platform fix before it can use saved credentials.',
  ],
  [
    'no_answer',
    'the computer received the command but did not answer in time. It may have taken partial effect, so check the current state before running it again.',
  ],
  [
    'no_cli',
    'this computer is online, but the LobeHub CLI on it, the only client that can use saved credentials, is not connected, so the command was not started. LobeHub starts that CLI itself and one started by hand cannot use saved credentials. Retrying will not help; tell the user to restart this computer.',
  ],
  [
    'offline',
    'the computer is not connected right now, so the command was not started. Try again once it shows as online.',
  ],
  [
    'outdated',
    'the LobeHub CLI on this computer is too old to use saved credentials, so the command was not started. Retrying will not help until the CLI is updated.',
  ],
  ['output', 'the command was stopped because it printed more than 64 KB. Reduce its output.'],
  [
    'rejected',
    'the computer could not start the command with this credential. Do not retry automatically; tell the user.',
  ],
  [
    'start',
    'the command was not started: its shell or working directory is unavailable on this computer.',
  ],
  [
    'timeout',
    'the command was stopped at the 20-second limit for commands that use a saved credential. It may have taken partial effect.',
  ],
  [
    'unmanaged',
    'the LobeHub client connected on this computer was not started by LobeHub, so it cannot use saved credentials and the command was not started. Retrying will not help; tell the user to restart this computer.',
  ],
  [
    'unreachable',
    'the connection to the computer failed, so it is unknown whether the command ran. Check the current state before running it again.',
  ],
]);
const NO_RESULT_UNKNOWN =
  'the computer reported no exit code or reason, so the command may not have started. Do not retry automatically.';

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
    if ('reason' in selected) return fail(UNAVAILABLE[selected.reason]);
    const { command, credentialKey: key } = parsed.data;
    const grant = findApprovedCredential(selected.operation.metadata, { ...selected.address, key });
    if (!grant)
      return fail(
        'Request authorization for this credential on the selected managed computer first.',
      );
    const issued = await issueDeviceCredentialCommand({
      ...selected.address,
      ...(selected.deviceScope && { deviceScope: selected.deviceScope }),
      command,
      credentialId: grant.credentialId,
      cwd: ctx.workingDirectory,
      key,
      operationId: selected.operationId,
      sandbox: ctx.localSandbox === true,
      sandboxNetwork: ctx.localSandboxNetwork === true,
      topicId: selected.topicId,
    });
    const result = await deviceGateway.runManagedCredentialCommand(
      {
        deviceId: selected.address.deviceId,
        userId: selected.address.userId,
        workspaceId: issued.deviceWorkspaceId,
      },
      issued.ticket,
      { computer: issued.computer },
    );
    if (!result)
      return fail(
        'The managed computer did not return a result. Do not retry automatically or fall back to another device.',
      );
    const { exitCode, reason, stderr, stdout, success } = result;
    const error =
      success || exitCode !== undefined ? undefined : (NO_RESULT.get(reason) ?? NO_RESULT_UNKNOWN);
    const content = formatCommandResult({ error, exitCode, stderr, stdout, success });
    return {
      content,
      ...(!success && {
        error: {
          kind: 'stop',
          message: error
            ? `Managed credential command failed: ${error}`
            : 'Managed credential command failed',
          type: 'CommandFailed',
        },
      }),
      state: { exitCode, isBackground: false, stderr, stdout, success },
      success,
    };
  } catch (error) {
    if (error instanceof ManagedComputerOfflineError)
      return fail(`Managed credential command failed: ${NO_RESULT.get('offline')}`);
    return fail('Managed credential command unavailable. No fallback was attempted.');
  }
}
