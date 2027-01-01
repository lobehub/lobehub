import {
  LocalSystemApiName,
  LocalSystemIdentifier,
  LocalSystemManifest,
} from '@lobechat/builtin-tool-local-system';
import { withShellBackgroundTask } from '@lobechat/tool-runtime';

import { executeAuthorizedDeviceToolCall } from '@/server/services/deviceGateway/authorizedToolCall';
import {
  awaitManagedDeviceForToolCall,
  isDeviceUnreachableResult,
} from '@/server/services/deviceGateway/managedDeviceWake';
import { buildShellCompletion } from '@/server/services/deviceGateway/toolCallCompletion';
import { runWithDeviceCredential } from '@/server/services/managedDeviceCredential/tools';
import { mayPostToChannels } from '@/server/services/toolExecution/channelPostAccess';
import {
  buildDeviceLhEnv,
  signDeviceRunToken,
} from '@/server/services/toolExecution/preprocessLhCommand';

import {
  buildAgentFileScanRequest,
  collectAgentFileScan,
  withoutScanRequest,
  withScanRequest,
} from './agentFileDiscovery';
import { uploadDeviceImageRead } from './deviceImageRead';
import { buildNoActiveDeviceResult, REMOTE_DEVICE_TOOL_IDENTIFIER } from './noActiveDevice';
import { resolveContentWorkspaceId, resolveRunWorkspaceId } from './resolveWorkspaceScope';
import { type ServerRuntimeRegistration } from './types';
import { buildUnboundedSearchResult, detectUnboundedSearch } from './unboundedSearch';
import { withoutDeviceReplay } from './withoutDeviceReplay';

/**
 * Which arg carries the working directory for the APIs that consume one. The
 * model never picks the working directory — the system prompt's
 * `{{workingDirectory}}` tells it where it is — so the runtime injects it as the
 * tool call's cwd/scope. `executeToolCall` only forwards `arguments`, so it must
 * ride in the args; the daemon otherwise falls back to `process.cwd()` (= `/`
 * for a Finder/Dock-launched app):
 *
 * - `runCommand → cwd`: the manifest deliberately hides `cwd`, but the daemon
 *   spawns in `params.cwd`.
 * - `executeCode → cwd`: the interpreter is spawned through the same shell, so
 *   the snippet's relative paths resolve in the bound directory rather than `/`.
 * - file ops (`readFile`/`writeFile`/`editFile`/`moveFiles`) → `cwd`:
 *   the daemon resolves a relative `path`/`file_path`/move item against
 *   `params.cwd` (see `resolveAgainstCwd`), so a model-supplied relative path
 *   lands in the bound directory instead of `/`. Absolute paths ignore it.
 * - search ops (`searchFiles`/`globFiles`/`grepContent`) → `scope`: their
 *   manifest claims `scope` "defaults to the working directory", but the daemon
 *   falls back to `process.cwd()`. Inject `scope` so that promise holds.
 *
 * APIs that act on a command id (getCommandOutput / killCommand) take neither.
 */
const WORKING_DIR_ARG: Partial<Record<string, 'cwd' | 'scope'>> = {
  [LocalSystemApiName.editFile]: 'cwd',
  [LocalSystemApiName.executeCode]: 'cwd',
  [LocalSystemApiName.globFiles]: 'scope',
  [LocalSystemApiName.grepContent]: 'scope',
  [LocalSystemApiName.moveFiles]: 'cwd',
  [LocalSystemApiName.readFile]: 'cwd',
  [LocalSystemApiName.runCommand]: 'cwd',
  [LocalSystemApiName.searchFiles]: 'scope',
  [LocalSystemApiName.writeFile]: 'cwd',
};

export const localSystemRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId) {
      throw new Error('userId is required for Local System device proxy execution');
    }
    // No active device: `activeDeviceId` is legitimately empty in device-capable
    // runs (never bound yet, or the device dropped offline mid-run and the plan
    // re-resolved to `device-unrouted`). Historically this guard threw a bare
    // error string with no recovery path — the model kept stalling on it (see
    // agent vent reports). Return a structured, actionable result per API call
    // instead: the model is told exactly how to recover (activate a device, or
    // ask the user to reconnect) rather than hitting an opaque failure.
    if (!context.activeDeviceId) {
      const noDevice = buildNoActiveDeviceResult('Local System', {
        remoteDeviceToolAvailable: context.toolManifestMap
          ? REMOTE_DEVICE_TOOL_IDENTIFIER in context.toolManifestMap
          : true,
      });

      const proxy: Record<string, (args: any) => Promise<any>> = {};
      for (const api of LocalSystemManifest.api) {
        proxy[api.name] = async () => noDevice;
      }
      return proxy;
    }

    // Resolve the workspace scope the same way `remote-device` does, recovering
    // it from the running agent when the run-scoped `context.workspaceId` was
    // lost (see `resolveRunWorkspaceId`). Without this, a workspace device the
    // model just activated via listOnlineDevices would be addressed under the
    // personal principal and every filesystem/shell call against it would miss.
    // Resolved once, shared by every api call in this step.
    let workspaceIdPromise: Promise<string | undefined> | undefined;
    const getDeviceWorkspaceId = () => (workspaceIdPromise ??= resolveRunWorkspaceId(context));

    // Content scope — which workspace's data a command operates on — is a
    // different question from which gateway pool addresses the device, so it
    // must NOT reuse `getDeviceWorkspaceId` (that one intentionally returns
    // undefined for a personal-scope device).
    let contentWorkspaceIdPromise: Promise<string | undefined> | undefined;
    const getContentWorkspaceId = () =>
      (contentWorkspaceIdPromise ??= resolveContentWorkspaceId(context));

    const proxy: Record<string, (args: any) => Promise<any>> = {};

    for (const api of LocalSystemManifest.api) {
      const workingDirArg = WORKING_DIR_ARG[api.name];
      proxy[api.name] = async (args: any) => {
        if (
          api.name === LocalSystemApiName.runCommand &&
          args &&
          Object.hasOwn(args, 'credentialKey')
        ) {
          return runWithDeviceCredential(context, args);
        }
        // A home- or system-wide search holds the run for minutes and the
        // approval blacklist does not stop it in an auto-run session, so it
        // is answered here, before it reaches the device.
        if (api.name === LocalSystemApiName.runCommand && typeof args?.command === 'string') {
          const search = detectUnboundedSearch(args.command, {
            workingDirectory: context.workingDirectory,
          });
          if (search) {
            return buildUnboundedSearchResult(search, {
              workingDirectory: context.workingDirectory,
            });
          }
        }
        // Inject the device-bound cwd/scope when the model didn't supply one
        // or explicitly passed `.` (a relative reference that resolves to
        // process.cwd() on the device side — the LobeHub install directory on
        // packaged desktop instead of the user's actual workspace).
        //
        // `cwd` and `scope` differ in how much the model is trusted:
        // - `scope` IS a manifest field (the model may legitimately point a
        //   search at a subdirectory), and the out-of-scope intervention audit
        //   inspects it. Only fill it in when absent/`.`.
        // - `cwd` is NOT in the manifest for ANY api — the model can never
        //   legitimately set it, and the audit does not inspect it. So it is
        //   stripped from every call before dispatch, and re-added only for the
        //   apis that consume it, with the device-bound value.
        //
        // Stripping has to be unconditional, not limited to the `cwd`-arg apis:
        // downstream, `cwd` also acts as a legacy search-root alias and as the
        // base a relative `scope` resolves against. Left in place on a search
        // call, `globFiles({ pattern: 'passwd', scope: 'etc', cwd: '/' })` would
        // be approved by the audit as a workspace-relative `scope` and then
        // execute against `/etc`. Likewise `readFile({ path: 'passwd', cwd:
        // '/etc' })` — only `path` is audited, and it looks workspace-relative.
        const { cwd: _offContractCwd, ...sanitized } = withoutScanRequest(
          (args ?? {}) as Record<string, unknown>,
        );
        let finalArgs = sanitized as typeof args;
        if (workingDirArg && context.workingDirectory) {
          const scopeValue: unknown = finalArgs?.[workingDirArg];
          // `cwd` was just stripped, so a `cwd`-arg api always needs it back.
          const needsInjection =
            workingDirArg === 'cwd' || scopeValue == null || scopeValue === '.';
          if (needsInjection) {
            finalArgs = { ...finalArgs, [workingDirArg]: context.workingDirectory };
          }
        }

        // The sandbox decision belongs to the run's owner, not to the model: it
        // comes from the resolved execution context and overrides anything that
        // arrived in the LLM args (the manifest doesn't expose the field, but a
        // model that guessed it must not be able to switch its own fence off —
        // or on). Every api that spawns a process needs it, not just
        // `runCommand`: `executeCode` starts its interpreter through the very
        // same shell.
        const withLocalSandbox = (sandboxArgs: typeof args): typeof args =>
          context.localSandbox === undefined
            ? sandboxArgs
            : {
                ...sandboxArgs,
                sandbox: context.localSandbox,
                // Only meaningful for a fenced run, so don't add noise to the
                // args of an unfenced one.
                ...(context.localSandbox
                  ? { sandboxNetwork: context.localSandboxNetwork === true }
                  : {}),
              };

        // A device shell has its own `lh`, so nothing is rewritten — but the
        // CLI would resolve to the device credentials' PERSONAL scope, which is
        // how a workspace agent ends up unable to find (or edit) itself. Set on
        // every command, so an `lh` reached indirectly (`bash -lc 'lh …'`, a
        // script, a Makefile) inherits the scope too. The run id travels with
        // it: `lh goal plan` and the other run-attributed commands need it. The
        // model's own `env` wins: it may be deliberately overriding the scope.
        if (api.name === LocalSystemApiName.runCommand && typeof finalArgs?.command === 'string') {
          // `sandboxRoot` moves the fence; like `sandbox` below it is host-owned
          // (only the skills runtime sets it), so a model-supplied one is dropped.
          const { sandboxRoot: _offContractSandboxRoot, ...commandArgs } = finalArgs as Record<
            string,
            unknown
          >;
          finalArgs = {
            ...(commandArgs as typeof finalArgs),
            topicId: context.topicId,
            agentId: context.agentId,
          };
          const contentWorkspaceId = await getContentWorkspaceId();
          const lhEnv = buildDeviceLhEnv({
            agentId: context.agentId,
            deviceId: context.activeDeviceId,
            model: context.model,
            operationId: context.operationId,
            provider: context.provider,
            // Inside a run `lh` uses only the run's own sign-in, never the device's login.
            runToken: await signDeviceRunToken({
              channelPost: mayPostToChannels(context.botContext),
              deviceId: context.activeDeviceId,
              operationId: context.operationId,
              shareVisitor: !!context.agentShareVisitor || !!context.answersSomeoneElse,
              userId: context.userId,
              workspaceId: contentWorkspaceId,
            }),
            topicId: context.topicId,
            workspaceId: contentWorkspaceId,
          });
          if (lhEnv) finalArgs = { ...finalArgs, env: { ...lhEnv, ...finalArgs.env } };

          finalArgs = withLocalSandbox(finalArgs);
        }

        // A snippet has no command line to decorate, only a fence to inherit.
        // The model's own sandbox fields go first, for the reason the command
        // path drops `sandboxRoot`: the fence is not the model's to move, to
        // widen, or to switch off.
        if (api.name === LocalSystemApiName.executeCode) {
          const {
            sandbox: _offContractSandbox,
            sandboxNetwork: _offContractSandboxNetwork,
            sandboxRoot: _offContractSandboxRoot,
            ...codeArgs
          } = finalArgs as Record<string, unknown>;
          finalArgs = withLocalSandbox(codeArgs as typeof args);
        }

        // A file tool or command entering a directory the run has not scanned
        // asks the device, in the same call, for that directory's agent files.
        // See `agentFileDiscovery`.
        // Not for a visitor behind the fence: the agent files there are the visitor's own or the
        // owner's shared material, neither of them this run's project.
        const scanRequest = buildAgentFileScanRequest({
          agentFiles: context.agentShareVisitor?.visitorFence ? undefined : context.agentFiles,
          apiName: api.name,
          args: finalArgs,
          workingDirectory: context.workingDirectory,
        });
        finalArgs = withScanRequest(finalArgs, scanRequest);

        const deviceWorkspaceId = await getDeviceWorkspaceId();
        // Only a command can outlive its call. The device may keep watching it
        // and report the final result later, which lets the transport park the
        // run instead of the model polling. A background start is answered with
        // its `shell_id` at once, so nothing waits for its end.
        const completion =
          api.name === LocalSystemApiName.runCommand && finalArgs?.run_in_background !== true
            ? buildShellCompletion(context.toolCallId)
            : undefined;
        const execute = () =>
          executeAuthorizedDeviceToolCall(
            context.serverDB,
            {
              completion,
              deviceId: context.activeDeviceId!,
              operationId: context.operationId,
              userId: context.userId!,
              visitor: context.agentShareVisitor,
              // Workspace devices live under the `workspace:<id>` principal in
              // the gateway, so the relay needs the workspaceId to address the
              // right DO pool. Personal device runs resolve to undefined.
              workspaceId: deviceWorkspaceId,
            },
            {
              apiName: api.name,
              arguments: JSON.stringify(finalArgs),
              identifier: LocalSystemIdentifier,
            },
            context.executionTimeoutMs,
          );
        let result = await execute();

        // A managed cloud device that is asleep or still starting is woken and
        // waited for briefly. Nothing ran on it, so the call is sent once more
        // when it comes online; otherwise the model is told to retry rather
        // than to ask the user to reconnect a machine.
        if (isDeviceUnreachableResult(result) && context.serverDB) {
          const managed = await awaitManagedDeviceForToolCall(
            { db: context.serverDB, userId: context.userId!, workspaceId: deviceWorkspaceId },
            context.activeDeviceId!,
          );
          if (managed === 'online') result = await execute();
          else if (managed) return withoutDeviceReplay(managed);
        }

        result = collectAgentFileScan(result, {
          deviceId: context.activeDeviceId!,
          requested: !!scanRequest,
          run: context.agentFiles ?? { instructionPaths: [], knownDirs: [], skillNames: [] },
        });

        if (api.name === LocalSystemApiName.runCommand && typeof finalArgs?.command === 'string')
          result = {
            ...result,
            state: withShellBackgroundTask(result.state, {
              command: finalArgs.command,
              description: finalArgs.description,
              host: {
                deviceId: context.activeDeviceId!,
                kind: 'device',
                ...(deviceWorkspaceId && { workspaceId: deviceWorkspaceId }),
              },
            }),
          };

        if (api.name === LocalSystemApiName.readFile)
          result = await uploadDeviceImageRead(result, {
            args: finalArgs,
            cwd: finalArgs?.cwd,
            deviceId: context.activeDeviceId!,
            deviceWorkspaceId,
            getContentWorkspaceId,
            serverDB: context.serverDB,
            userId: context.userId!,
            visitor: context.agentShareVisitor,
          });

        return withoutDeviceReplay(result);
      };
    }

    return proxy;
  },
  identifier: LocalSystemIdentifier,
};
