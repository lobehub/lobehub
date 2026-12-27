/**
 * Lobe Skills Executor
 *
 * Creates and exports the SkillsExecutor instance for registration.
 * Injects agentSkillService as dependency.
 */
import type { CommandResult } from '@lobechat/builtin-tool-skills';
import { SkillsExecutionRuntime } from '@lobechat/builtin-tool-skills/executionRuntime';
import { SkillsExecutor } from '@lobechat/builtin-tool-skills/executor';
import type { BuiltinToolContext } from '@lobechat/types';

import type { CallToolResult } from '@/server/routers/tools/market';
import { agentSkillRegistryService } from '@/services/agentSkillRegistry';
import { cloudSandboxService } from '@/services/cloudSandbox';
import { agentSkillService } from '@/services/skill';
import { useChatStore } from '@/store/chat';

import { clientSkillCatalog } from './clientSkillCatalog';
import { syncWrittenSkill } from './syncWrittenSkill';

/**
 * Map a cloud sandbox `runCommand` / `getCommandOutput` result. A command that
 * outlived its wait (or a poll that caught it mid-run) has no exit code yet: it is
 * reported as still running with its `shell_id`, not as exit 0.
 */
const toCommandResult = (result: CallToolResult, polledId?: string): CommandResult => {
  if (!result.success) {
    return {
      executionEnv: 'sandbox',
      exitCode: 1,
      output: '',
      ...(result.sessionExpiredAndRecreated && { sessionExpiredAndRecreated: true }),
      stderr: result.error?.message || 'Command execution failed',
      success: false,
    };
  }

  const raw = result.result || {};
  const reportedExitCode = typeof raw.exitCode === 'number' ? raw.exitCode : undefined;
  const running = raw.running === true || (raw.running !== false && reportedExitCode === undefined);
  const success =
    typeof raw.success === 'boolean' ? raw.success : running || reportedExitCode === 0;
  const shellId =
    (typeof raw.commandId === 'string' && raw.commandId) ||
    (typeof raw.shell_id === 'string' && raw.shell_id) ||
    polledId;

  return {
    // Web-client commands execute in the cloud sandbox, matching the server runtime's stamping.
    executionEnv: 'sandbox',
    ...(!running && { exitCode: reportedExitCode ?? (success ? 0 : 1) }),
    output: raw.stdout || raw.output || '',
    ...(result.sessionExpiredAndRecreated && { sessionExpiredAndRecreated: true }),
    ...(running && shellId && { shellId }),
    stderr: raw.stderr || '',
    success,
  };
};

// Create runtime with client-side service
const runtime = (ctx: BuiltinToolContext) => {
  const { builtinSkills, lookup } = clientSkillCatalog(ctx);
  return new SkillsExecutionRuntime({
    // The authoring APIs always write for the run's own agent; a run without
    // one gets the runtime's "not available" refusal.
    authoring: ctx.agentId
      ? { agentId: ctx.agentId, operationId: ctx.operationId, service: agentSkillRegistryService }
      : undefined,
    builtinSkills,
    service: {
      execScript: async (command, options) => {
        const { activatedSkills, description } = options;

        // Cloud: execute via Cloud Sandbox with execScript tool
        // Server will resolve zipUrls for all activatedSkills
        const chatState = useChatStore.getState();
        const topicId = chatState.activeTopicId || 'default';

        try {
          // Call cloud sandbox execScript tool
          const result = await cloudSandboxService.callTool(
            'execScript',
            {
              activatedSkills,
              command,
              description,
            },
            { topicId },
          );

          if (!result.success) {
            return {
              executionEnv: 'sandbox' as const,
              exitCode: 1,
              output: '',
              ...(result.sessionExpiredAndRecreated && { sessionExpiredAndRecreated: true }),
              stderr: result.error?.message || 'Command execution failed',
              success: false,
            };
          }

          const sandboxResult = result.result || {};

          return {
            // Web-client commands execute in the cloud sandbox — stamp the
            // execution env so the file-edit scanner excludes these rows
            // (sandbox delivery goes through exportFile, not the card), matching
            // the server runtime's stamping.
            executionEnv: 'sandbox' as const,
            exitCode: sandboxResult.exitCode ?? (result.success ? 0 : 1),
            output: sandboxResult.stdout || sandboxResult.output || '',
            ...(result.sessionExpiredAndRecreated && { sessionExpiredAndRecreated: true }),
            stderr: sandboxResult.stderr || '',
            success:
              result.success &&
              (sandboxResult.exitCode === 0 || sandboxResult.exitCode === undefined),
          };
        } catch (error) {
          return {
            executionEnv: 'sandbox' as const,
            exitCode: 1,
            output: '',
            stderr: (error as Error).message || 'Command execution failed',
            success: false,
          };
        }
      },
      exportFile: async (path, filename) => {
        // Get current session context
        const chatState = useChatStore.getState();
        const topicId = chatState.activeTopicId || 'default';

        try {
          // Call cloud sandbox exportAndUploadFile
          const result = await cloudSandboxService.exportAndUploadFile(path, filename, topicId);

          return {
            fileId: result.fileId,
            filename: result.filename,
            mimeType: result.mimeType,
            size: result.size,
            success: result.success,
            url: result.url,
          };
        } catch {
          return {
            filename,
            success: false,
          };
        }
      },
      ...lookup,
      readResource: (id, path) => agentSkillService.readResource(id, path),
      getCommandOutput: async ({ commandId }) => {
        const topicId = useChatStore.getState().activeTopicId || 'default';

        try {
          const result = await cloudSandboxService.callTool(
            'getCommandOutput',
            { commandId },
            { topicId },
          );
          return toCommandResult(result, commandId);
        } catch (error) {
          return {
            executionEnv: 'sandbox' as const,
            output: '',
            stderr: (error as Error).message || 'Reading command output failed',
            success: false,
          };
        }
      },
      runCommand: async ({ command, timeout }) => {
        // Cloud: execute via Cloud Sandbox
        // Get current session context for sandbox isolation
        const chatState = useChatStore.getState();
        const topicId = chatState.activeTopicId || 'default';

        try {
          // Call cloud sandbox via TRPC
          // Note: userId is automatically set by server from authenticated context
          const result = await cloudSandboxService.callTool(
            'runCommand',
            {
              command,
              description: `Execute skill command: ${command.slice(0, 100)}${command.length > 100 ? '...' : ''}`,
              timeout,
            },
            { topicId },
          );

          if (!result.success) {
            return {
              executionEnv: 'sandbox' as const,
              exitCode: 1,
              output: '',
              ...(result.sessionExpiredAndRecreated && { sessionExpiredAndRecreated: true }),
              stderr: result.error?.message || 'Command execution failed',
              success: false,
            };
          }

          return toCommandResult(result);
        } catch (error) {
          return {
            executionEnv: 'sandbox' as const,
            exitCode: 1,
            output: '',
            stderr: (error as Error).message || 'Command execution failed',
            success: false,
          };
        }
      },
    },
  });
};

// Create executor instance with the runtime
export const skillsExecutor = new SkillsExecutor(runtime, { onSkillWritten: syncWrittenSkill });
