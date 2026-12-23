import {
  LocalSystemApiName,
  LocalSystemIdentifier,
  LocalSystemManifest,
} from '@lobechat/builtin-tool-local-system';
import { isRecord } from '@lobechat/utils/object';

import type { Proposal } from '@/server/modules/AgentLoop/proto/action_pb';
import type { Plan, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { buildDeviceLhEnv } from '@/server/services/toolExecution/preprocessLhCommand';
import { WORKING_DIR_ARG } from '@/server/services/toolExecution/serverRuntimes/directoryArgument';
import {
  detectUnboundedSearch,
  UNBOUNDED_SEARCH_ERROR_CODE,
} from '@/server/services/toolExecution/serverRuntimes/unboundedSearch';

import { type DeviceDirectory, directoryFeature } from './deviceDirectory';
import { withinDirectory } from './devicePaths';
import { deviceSkill, skillDeviceFeature } from './deviceSkill';
import { invalid, type LockedTurn, revoked } from './state';
import { readArgs } from './toolArguments';
import { grantableDeviceTool } from './workspaceDevice';

const fileOps: Partial<Record<string, string>> = {
  [LocalSystemApiName.readFile]: 'path',
  [LocalSystemApiName.writeFile]: 'path',
  [LocalSystemApiName.editFile]: 'file_path',
};

/** A device skill is also a shell command. Check the host-bound directory
 * before creating an approval, but keep its private path off the tool card. */
export function deviceSearchDenial(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  workingDirectory?: string,
) {
  if (
    (tool.apiName !== LocalSystemApiName.runCommand && !deviceSkill(tool)) ||
    typeof args.command !== 'string' ||
    !detectUnboundedSearch(args.command, { workingDirectory })
  )
    return;
  return {
    blockedContent:
      'Command not run. Search a specific project directory and exclude dependency and build folders, or ask the user which directory to use.',
    blockedReason: UNBOUNDED_SEARCH_ERROR_CODE,
    status: 'rejected' as const,
  };
}

/** Restrict every path-bearing argument, including both sides of moves.
 * Relative paths are made absolute on the host so a daemon default cannot
 * silently redirect a request. A command still requires explicit approval. */
function scopeArguments(api: string, args: Record<string, unknown>, root: string) {
  const field = fileOps[api];
  if (field) args[field] = withinDirectory(root, args[field]);
  if (api === LocalSystemApiName.moveFiles) {
    if (!Array.isArray(args.items)) invalid();
    args.items = args.items.map((item) => {
      if (!isRecord(item)) invalid();
      return {
        oldPath: withinDirectory(root, item.oldPath),
        newPath: withinDirectory(root, item.newPath),
      };
    });
  }
  if (api === LocalSystemApiName.globFiles) withinDirectory(root, args.pattern);
  if (api === LocalSystemApiName.grepContent && args.glob !== undefined)
    withinDirectory(root, args.glob);
  const key = WORKING_DIR_ARG[api];
  if (key === 'cwd') args.cwd = root;
  if (key === 'scope') args.scope = withinDirectory(root, args.scope ?? '.');
}

export function deviceArguments(
  turn: LockedTurn,
  plan: Plan,
  directory: DeviceDirectory | undefined,
  proposal: Proposal,
  resourceVersion?: string,
) {
  const call = proposal.call;
  const tool = plan.tools.find((item) => item.name === call?.name);
  if (!tool || !call) revoked();
  const skill = deviceSkill(tool);
  if (!skill && (tool.namespace !== LocalSystemIdentifier || tool.scopes[2] === 'mcp.device.v1'))
    return;
  if (
    skill &&
    (!plan.features.includes(skillDeviceFeature) ||
      !tool.approvalRequired ||
      directory?.ownerId !== turn.row.userId ||
      (directory.sandbox && !directory.path))
  )
    revoked();
  if (
    (!skill && !grantableDeviceTool(tool)) ||
    !plan.features.includes(directoryFeature) ||
    !directory ||
    turn.state.agentShare ||
    turn.state.external ||
    (tool.deviceOwnerId || turn.row.userId) !== directory.ownerId ||
    proposal.deviceOwnerId !== tool.deviceOwnerId ||
    proposal.target !== directory.deviceId ||
    tool.target !== directory.deviceId ||
    tool.version !== proposal.definitionVersion
  )
    revoked();
  const api = skill ? LocalSystemApiName.runCommand : tool.apiName;
  const schema = LocalSystemManifest.api.find((item) => item.name === api)?.parameters;
  const input = readArgs(call.argumentsJson);
  if (!schema?.properties || !isRecord(input)) invalid();
  // No host field, hidden scan request, credential, sandbox switch or cwd
  // may enter the wire from the model's extensible JSON object.
  if (skill && Object.keys(input).some((key) => key !== 'command' && key !== 'description'))
    invalid();
  const args: Record<string, unknown> = skill
    ? { command: input.command, __loopSkill: [] }
    : Object.fromEntries(
        Object.entries(input).filter(([key]) => Object.hasOwn(schema.properties!, key)),
      );
  if (resourceVersion && !directory.path) revoked();
  if (directory.path) {
    if (!directory.registeredRoot) revoked();
    scopeArguments(api, args, directory.path);
    // The endpoint checks the physical path against the enrolled root and
    // the narrower approval scope. Only a claim can supply this envelope.
    args.__loopDirectory = {
      root: directory.registeredRoot,
      path: directory.path,
      resourceVersion,
    };
  }
  if (api === LocalSystemApiName.runCommand) {
    if (
      Object.hasOwn(input, 'credentialKey') ||
      !tool.approvalRequired ||
      typeof args.command !== 'string'
    )
      revoked();
    const { agentId, topicId, workspaceId, id: operationId } = turn.row;
    if (!agentId || !topicId) revoked();
    const env = buildDeviceLhEnv({
      agentId,
      topicId,
      operationId,
      workspaceId: workspaceId ?? undefined,
      deviceId: directory.deviceId,
      model: plan.route?.model,
      provider: plan.route?.provider,
    });
    Object.assign(args, {
      agentId,
      topicId,
      sandbox: directory.sandbox,
      ...(directory.sandbox && { sandboxNetwork: directory.sandboxNetwork }),
      env: { ...(isRecord(args.env) ? args.env : {}), ...env },
    });
  }
  const wire = JSON.stringify(args);
  if (Buffer.byteLength(wire) > 256 * 1024) invalid();
  return wire;
}
