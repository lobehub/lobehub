import { AcceptanceEvidenceManifest } from '@lobechat/builtin-tool-acceptance-evidence';
import { LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import {
  ActivatorExecutionRuntime,
  type ActivatorRuntimeService,
  type ToolManifestInfo,
} from '@lobechat/builtin-tool-activator/executionRuntime';
import { AgentBuilderManifest } from '@lobechat/builtin-tool-agent-builder';
import { AttachmentsManifest } from '@lobechat/builtin-tool-attachments';
import { AuvManifest } from '@lobechat/builtin-tool-auv';
import { BriefManifest } from '@lobechat/builtin-tool-brief';
import { BrowserManifest } from '@lobechat/builtin-tool-browser';
import { CloudSandboxManifest } from '@lobechat/builtin-tool-cloud-sandbox';
import { GoalReportManifest, GoalSupervisorManifest } from '@lobechat/builtin-tool-goal';
import { GroupAgentBuilderManifest } from '@lobechat/builtin-tool-group-agent-builder';
import { LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { MessageManifest } from '@lobechat/builtin-tool-message';
import { PageAgentManifest } from '@lobechat/builtin-tool-page-agent';
import { ProjectManifest } from '@lobechat/builtin-tool-project';
import { type SkillsExecutionRuntime } from '@lobechat/builtin-tool-skills/executionRuntime';
import { TaskManifest } from '@lobechat/builtin-tool-task';
import { VerifyToolManifest } from '@lobechat/builtin-tool-verify';
import { WebhookDeliveryManifest } from '@lobechat/builtin-tool-webhook';
import {
  alwaysOnToolIds,
  builtinTools,
  groupSupervisorToolIds,
  isBuiltinToolIdentifier,
} from '@lobechat/builtin-tools';
import { describeLockedDevicePicker } from '@lobechat/types';

import {
  emitToolOutcomeSafely,
  resolveToolOutcomeScope,
} from '@/server/services/agentSignal/procedure';
import { redisPolicyStateStore } from '@/server/services/agentSignal/store/adapters/redis/policyStateStore';

import type { ToolExecutionContext } from '../types';
import { REMOTE_DEVICE_TOOL_IDENTIFIER } from './noActiveDevice';
import { createSkillActivationRuntime } from './skillActivation';
import { type ServerRuntimeRegistration } from './types';

/**
 * A skill miss lists every available skill in its content. The reported reason
 * only needs the leading sentence that says what went wrong.
 */
const MAX_ERROR_REASON_LENGTH = 200;

const DEVICE_EXECUTION_TOOLS = new Set([
  AuvManifest.identifier,
  BrowserManifest.identifier,
  LocalSystemManifest.identifier,
]);

// Device tools set `discoverable: isDesktop`, which evaluates to `false` on the
// server even though gateway-routed sessions inject them dynamically. Keep them
// out of the internal-tool bucket so they receive device-specific explanations
// instead of being misreported as internal system tools.
const NON_DISCOVERABLE_INTERNAL_TOOLS = new Set(
  builtinTools
    .filter((tool) => tool.discoverable === false && !DEVICE_EXECUTION_TOOLS.has(tool.identifier))
    .map((tool) => tool.identifier),
);

const VERIFICATION_INTERNAL_TOOLS = new Set([
  AcceptanceEvidenceManifest.identifier,
  VerifyToolManifest.identifier,
]);

const EDITOR_INTERNAL_TOOLS = new Set([
  AgentBuilderManifest.identifier,
  GroupAgentBuilderManifest.identifier,
  PageAgentManifest.identifier,
]);

const GOAL_INTERNAL_TOOLS = new Set([
  BriefManifest.identifier,
  GoalReportManifest.identifier,
  GoalSupervisorManifest.identifier,
]);

/**
 * Explain why a known builtin tool is absent from `context.toolManifestMap` so
 * the model gets an actionable reason instead of a bare "Not found".
 *
 * Unknown identifiers (typos, uninstalled MCP plugins, non-existent skills)
 * return `undefined` so they still surface under "Not found".
 */
const explainUnavailableBuiltinTool = (
  identifier: string,
  context: ToolExecutionContext,
): string | undefined => {
  // A device-locked run walls the picker off, so activating it can only fail;
  // say why, so the model sends the user to the device selector instead.
  if (identifier === REMOTE_DEVICE_TOOL_IDENTIFIER) {
    return context.executionPlan ? describeLockedDevicePicker(context.executionPlan) : undefined;
  }

  if (!isBuiltinToolIdentifier(identifier)) return undefined;

  if (context.agentShareVisitor) {
    return 'This tool is not available in shared conversations.';
  }

  if (groupSupervisorToolIds.includes(identifier)) {
    return 'This tool is only available to the supervisor agent of a group conversation and cannot be activated in this session.';
  }

  if (identifier === ProjectManifest.identifier) {
    return 'This tool is only available inside project conversations and cannot be manually activated.';
  }

  if (VERIFICATION_INTERNAL_TOOLS.has(identifier)) {
    return 'This internal tool is restricted to dedicated verification and acceptance runs and cannot be activated in this session.';
  }

  if (EDITOR_INTERNAL_TOOLS.has(identifier)) {
    return 'This internal tool is only available to its dedicated built-in editor agent and cannot be activated in this session.';
  }

  if (GOAL_INTERNAL_TOOLS.has(identifier)) {
    return 'This internal tool is restricted to goal orchestration runs and cannot be activated in this session.';
  }

  if (identifier === WebhookDeliveryManifest.identifier) {
    return 'This internal tool is only injected during routed webhook runs and cannot be manually activated.';
  }

  if (identifier === AttachmentsManifest.identifier) {
    return 'This internal tool is automatically enabled only when oversized file attachments are present and cannot be manually activated.';
  }

  if (alwaysOnToolIds.includes(identifier)) {
    return 'This core runtime tool is managed automatically by the platform and cannot be activated via activateTools.';
  }

  if (NON_DISCOVERABLE_INTERNAL_TOOLS.has(identifier)) {
    return 'This is an internal system tool and cannot be activated in this session.';
  }

  if (identifier === MessageManifest.identifier && !context.botContext) {
    return 'This tool is only available in bot/IM conversations and cannot be activated in this session.';
  }

  if (
    identifier === CloudSandboxManifest.identifier &&
    context.executionPlan &&
    context.executionPlan.kind !== 'sandbox' &&
    context.executionPlan.target !== 'auto'
  ) {
    return "Cloud Sandbox is not available under this session's current execution target.";
  }

  if (
    DEVICE_EXECUTION_TOOLS.has(identifier) &&
    context.executionPlan &&
    (context.executionPlan.kind === 'sandbox' || context.executionPlan.kind === 'none')
  ) {
    return 'This device tool is not available because this session has no local device execution target.';
  }

  if (identifier === TaskManifest.identifier) {
    return 'Task management (lobe-task) is not enabled in this conversation context (it may be disabled for this agent, gated off, or restricted by the current session mode). Only tools listed in <available_tools> can be activated.';
  }

  return 'This built-in tool is not enabled or available in the current conversation context. Only tools listed in <available_tools> can be activated.';
};

/**
 * Tools Activator Server Runtime
 * Resolves tool manifests from context.toolManifestMap (populated by the agent state).
 */
export const activatorRuntime: ServerRuntimeRegistration = {
  factory: async (context) => {
    // This factory runs for every tool call, so a list kept here only ever
    // sees the current call. What the run already offers the model — the
    // operation tool set plus earlier activations — arrives as
    // `enabledToolIds`; seeding from it is what lets a repeated request
    // answer "Already active".
    const activatedIds: string[] = [...(context.enabledToolIds ?? [])];
    const emitActivationOutcome = async (input: {
      errorReason?: string;
      identifiers: string[];
      /**
       * What was activated. Only a skill belongs to the skill procedure
       * domain; a tool is reported as a tool, with no domain, so it leaves no
       * skill record, marker or receipt behind.
       */
      kind: 'skill' | 'tool';
      status: 'failed' | 'succeeded';
      summary: string;
    }) => {
      if (!context.userId) return;

      const { scope, scopeKey } = resolveToolOutcomeScope({
        agentId: context.agentId,
        taskId: context.taskId,
        topicId: context.topicId,
        userId: context.userId,
      });

      const isSkill = input.kind === 'skill';

      await emitToolOutcomeSafely({
        apiName: isSkill ? 'activateSkill' : 'activateTools',
        context: { agentId: context.agentId, userId: context.userId },
        domainKey: isSkill ? 'skill:builtin-skill' : undefined,
        errorReason: input.errorReason,
        identifier: LobeActivatorIdentifier,
        intentClass: 'tool_command',
        messageId: context.messageId,
        operationId: context.operationId,
        policyStateStore: redisPolicyStateStore,
        relatedObjects: input.identifiers.map((id) => ({
          objectId: id,
          objectType: input.kind,
          relation: 'selected',
        })),
        scope,
        scopeKey,
        status: input.status,
        summary: input.summary,
        ttlSeconds: 7 * 24 * 60 * 60,
        toolAction: 'activate',
        toolCallId: context.toolCallId,
      });
    };

    // Share the full skill-activation runtime with `builtin-skills` so the
    // `activateTools` skill fallback resolves agent-document, filesystem
    // (project/device), and user-library skills under the exact same gates.
    //
    // Opened on the first skill activation, not here: this factory runs for
    // every tool call, and most `activateTools` calls name only tools. Opening
    // it reads the agent's config, its workspace and every skill document it
    // owns, none of which a tool activation uses.
    const { serverDB, userId } = context;
    let skillsRuntime: Promise<SkillsExecutionRuntime> | undefined;
    const getSkillsRuntime =
      serverDB && userId
        ? () => (skillsRuntime ??= createSkillActivationRuntime({ ...context, serverDB, userId }))
        : undefined;

    const service: ActivatorRuntimeService = {
      activateSkill: getSkillsRuntime
        ? async (args, options) => {
            const reportFailure = (errorReason: string) =>
              emitActivationOutcome({
                errorReason,
                identifiers: [args.name],
                kind: 'skill',
                status: 'failed',
                summary: 'Activator failed to select a skill.',
              });

            let result: Awaited<ReturnType<SkillsExecutionRuntime['activateSkill']>>;
            try {
              result = await (await getSkillsRuntime()).activateSkill(args);
            } catch (error) {
              await reportFailure((error as Error).message);
              throw error;
            }

            // The skills runtime answers a skill it cannot open with
            // `success: false` instead of throwing, so the result decides what
            // is reported. A miss while probing an `activateTools` identifier
            // is not a skill event: the identifier simply names nothing.
            if (result.success) {
              await emitActivationOutcome({
                identifiers: [args.name],
                kind: 'skill',
                status: 'succeeded',
                summary: 'Activator selected a skill.',
              });
            } else if (!options?.probe) {
              await reportFailure(result.content.slice(0, MAX_ERROR_REASON_LENGTH));
            }

            return result;
          }
        : undefined,
      explainNotFound: (identifier) => explainUnavailableBuiltinTool(identifier, context),
      getActivatedToolIds: () => [...activatedIds],
      getToolManifests: async (identifiers: string[]): Promise<ToolManifestInfo[]> => {
        // Note: context.toolManifestMap should only contain discoverable tools.
        // The caller is responsible for scoping this map to exclude hidden/internal tools.
        const results: ToolManifestInfo[] = [];

        for (const id of identifiers) {
          const manifest = context.toolManifestMap[id];
          if (!manifest) continue;

          results.push({
            apiDescriptions: manifest.api.map((a) => ({
              description: a.description,
              name: a.name,
            })),
            // Passed through for wire-name matching: non-builtin types
            // (`mcp`, `standalone`) append a `____<type>` segment to the
            // offered wire name, so resolving a copied name needs it.
            identifier: manifest.identifier,
            name: manifest.meta?.title ?? manifest.identifier,
            systemRole: manifest.systemRole,
            type: manifest.type,
          });
        }

        return results;
      },
      // Full discoverable list, for inverting `MD5HASH_…` wire-name segments
      // and resolving bare API names: neither can be probed against the
      // identifier-keyed map, so the runtime hashes every discoverable
      // identifier locally and matches the generated wire-name variants. Same
      // scoping as `getToolManifests` — the map only holds discoverable tools.
      listToolManifests: async (): Promise<ToolManifestInfo[]> =>
        Object.values(context.toolManifestMap ?? {}).map((manifest) => ({
          apiDescriptions: manifest.api.map((a) => ({ description: a.description, name: a.name })),
          identifier: manifest.identifier,
          name: manifest.meta?.title ?? manifest.identifier,
          systemRole: manifest.systemRole,
          type: manifest.type,
        })),
      markActivated: (identifiers: string[]) => {
        for (const id of identifiers) {
          if (!activatedIds.includes(id)) {
            activatedIds.push(id);
          }
        }
        void emitActivationOutcome({
          identifiers,
          kind: 'tool',
          status: 'succeeded',
          summary: 'Activator activated tools.',
        }).catch((error) => {
          console.error('[AgentSignal] Failed to emit activator outcome:', error);
        });
      },
    };

    return new ActivatorExecutionRuntime({ service });
  },
  identifier: LobeActivatorIdentifier,
};
