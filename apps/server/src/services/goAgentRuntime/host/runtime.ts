import type {
  AgentRunBinding,
  AgentRunLineage,
  AgentRunPlan,
  AgentRunPrincipal,
  AgentState,
  DiscoveredAgentFiles,
  RunAgentSnapshot,
} from '@lobechat/agent-runtime';
import type { LobeToolManifest, ToolDiscoveryConfig, ToolSource } from '@lobechat/context-engine';
import type {
  FrozenCredentialFacts,
  RuntimeMentionedAgent,
  StepContextTodoItem,
} from '@lobechat/types';
import { z } from 'zod';

import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import { open, seal } from './seal';

/** What the prompt says about LobeHub, as far as a tool may change it. */
export interface LiveFacts {
  /** Files of the agent, when some may have to be hidden from the conversation. */
  attachedFiles?: string[];
  /** Read when the turn started. Unset once the turn may have changed them. */
  credentials?: FrozenCredentialFacts;
  /** Tools that can be activated. Only the first request decides which. */
  discovery?: ToolDiscoveryConfig;
  /** Tools the first request offers. */
  enabledIds: string[];
  mentionedAgents?: RuntimeMentionedAgent[];
  /** Digests of what the engine has, by name. */
  sent: Record<string, string>;
  /**
   * Digest of what the shown documents in `sent` were made from, once that is
   * known. While it stays the same, nobody has to make them again.
   */
  shownDocuments?: string;
  /** Versions of widgets the approval rules know. */
  widgetVersions: string[];
}

/**
 * What tools read about the run and no table keeps. This server fixes it when
 * the turn starts. Everything the operation row holds is read from there.
 */
export interface ToolRunFacts {
  acceptsImageToolErrorCard?: boolean;
  /** Parts of the agent definition as it was when the turn started. */
  agent?: Pick<
    RunAgentSnapshot,
    | 'agencyConfig'
    | 'chatConfig'
    | 'description'
    | 'model'
    | 'name'
    | 'preserveThinkingOverride'
    | 'provider'
    | 'slug'
    | 'title'
  >;
  /** The device and working directory the turn started on. */
  binding?: Pick<AgentRunBinding, 'device' | 'executionBinding'>;
  disabledPluginIds?: string[];
  evalContext?: NonNullable<AgentState['world']>['eval'];
  /** Display names a group action may use instead of an agent ID. */
  groupMembers?: Record<string, { name: string }>;
  /** Paths of the instruction files the first request already shows. */
  instructionPaths?: string[];
  lineage?: AgentRunLineage;
  live?: LiveFacts;
  /** Connections of the MCP tools, credentials included, by identifier. */
  mcpParams?: Record<string, unknown>;
  plan?: Pick<AgentRunPlan, 'eval' | 'execution' | 'skills' | 'workingDirectory'>;
  principal?: AgentRunPrincipal;
  projectId?: string;
  tools: {
    enabledIds: string[];
    grantedIds?: string[];
    /** Every tool the run knows, offered or not. */
    knownIds: string[];
    sources?: Record<string, ToolSource>;
  };
}

/** What only the engine knows, because it changes from call to call. */
export interface ToolStepFacts {
  /** Skills the conversation activated so far. */
  activatedSkills?: unknown[];
  /** IDs of tools activated since the turn started, in order. */
  activatedToolIds?: string[];
  /** 1 for the first try. The same call is tried again after `retry`. */
  attempt?: number;
  /** Calls of this very tool in this turn, including this one. */
  callIndex?: number;
  /** Totals of the turn before this call, as stored on the operation. */
  cost?: AgentState['cost'];
  currentTodos?: StepContextTodoItem[];
  /** The device in use, once it is not the one the turn started with. */
  device?: AgentRunBinding['device'];
  /** Whose device that is. Only read together with `device`. */
  deviceScope?: 'personal' | 'workspace';
  discoveredAgentFiles?: DiscoveredAgentFiles;
  /**
   * Every tool the run knows, as far as the activator looks at one. Only sent
   * with its calls, and complete there.
   */
  knownTools?: Record<string, LobeToolManifest>;
  /** Attempts whose outcome nobody knows. They are no tries of the tool. */
  lost?: number;
  /** `batch` when the model asked for several server tools at once. */
  mode: 'batch' | 'single';
  model: string;
  provider: string;
  todoCallStreak?: number;
  usage?: AgentState['usage'];
}

/** `ExecuteToolRequest.runtime_json`. */
export interface ToolRuntime {
  /** `sealToolRun`, sent with the turn and returned unread. */
  run: string;
  step: ToolStepFacts;
}

const object = z.record(z.string(), z.unknown());
const runtimeSchema = z.object({
  run: z.string().min(1),
  step: z.looseObject({
    activatedSkills: z.array(z.unknown()).optional(),
    activatedToolIds: z.array(z.string()).optional(),
    attempt: z.number().int().positive().optional(),
    lost: z.number().int().nonnegative().optional(),
    callIndex: z.number().int().positive().optional(),
    cost: object.optional(),
    currentTodos: z.array(object).optional(),
    device: object.optional(),
    deviceScope: z.enum(['personal', 'workspace']).optional(),
    discoveredAgentFiles: z
      .looseObject({
        deviceId: z.string(),
        dirs: z.array(z.string()),
        instructionPaths: z.array(z.string()),
        skills: z.array(object),
      })
      .optional(),
    knownTools: z
      .record(
        z.string(),
        z.looseObject({
          api: z.array(z.looseObject({ name: z.string() })),
          identifier: z.string(),
          meta: object,
          type: z.string().optional(),
        }),
      )
      .optional(),
    mode: z.enum(['single', 'batch']),
    model: z.string(),
    provider: z.string(),
    todoCallStreak: z.number().int().nonnegative().optional(),
    usage: object.optional(),
  }),
});

/** The part of the previous engine's state that its tool transport reads. */
export function toolRunFacts(state: Partial<AgentState>): ToolRunFacts {
  const { binding, host, operationToolSet, origin, plan, principal, world } = state;
  const manifests: Record<string, LobeToolManifest & { mcpParams?: unknown }> = {
    ...operationToolSet?.manifestMap,
    ...operationToolSet?.deferredManifestMap,
  };
  const members = (world?.group as { agentMap?: Record<string, { name: string }> } | undefined)
    ?.agentMap;

  return {
    acceptsImageToolErrorCard: host?.acceptsImageToolErrorCard,
    agent: world?.agent && {
      agencyConfig: world.agent.agencyConfig,
      chatConfig: world.agent.chatConfig,
      description: world.agent.description,
      model: world.agent.model,
      name: world.agent.name,
      preserveThinkingOverride: world.agent.preserveThinkingOverride,
      provider: world.agent.provider,
      slug: world.agent.slug,
      title: world.agent.title,
    },
    binding: binding && { device: binding.device, executionBinding: binding.executionBinding },
    disabledPluginIds: world?.disabledPluginIds,
    evalContext: world?.eval,
    groupMembers:
      members &&
      Object.fromEntries(Object.entries(members).map(([id, { name }]) => [id, { name }])),
    instructionPaths: world?.projectInstructions?.flatMap((file) => (file.path ? [file.path] : [])),
    lineage: origin?.lineage,
    mcpParams: Object.fromEntries(
      Object.entries(manifests).flatMap(([id, { mcpParams }]) =>
        mcpParams ? [[id, mcpParams]] : [],
      ),
    ),
    plan: plan && {
      eval: plan.eval,
      execution: plan.execution,
      skills: plan.skills && {
        ...plan.skills,
        // Tools look a skill up by name. Its text is read where it is stored.
        skills: plan.skills.skills?.map(({ content: _content, ...skill }: any) => skill),
      },
      workingDirectory: plan.workingDirectory,
    },
    principal,
    projectId: origin?.projectId,
    tools: {
      enabledIds: operationToolSet?.enabledToolIds ?? [],
      grantedIds: operationToolSet?.grantedToolIds,
      knownIds: Object.keys(manifests),
      sources: operationToolSet?.sourceMap,
    },
  };
}

/** The definition Go stores. The connection stays in the sealed part. */
export const withoutConnection = <T extends object>(manifest: T): Omit<T, 'mcpParams'> => {
  const { mcpParams: _connection, ...definition } = manifest as T & { mcpParams?: unknown };
  return definition;
};

const context = (deployment: GoAgentRuntimeDeployment, turnId: string) => [
  'tool-run',
  deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
  turnId,
];

/**
 * The value `ToolRuntime.run` carries. Sealed, because it states who the run
 * acts for and what it may do, and this server must not take that from a
 * request.
 */
export async function sealToolRun(
  deployment: GoAgentRuntimeDeployment,
  turnId: string,
  facts: ToolRunFacts,
) {
  return Buffer.from(await seal(context(deployment, turnId), facts)).toString('base64');
}

export const openToolRun = (deployment: GoAgentRuntimeDeployment, turnId: string, sealed: string) =>
  open<ToolRunFacts>(context(deployment, turnId), Buffer.from(sealed, 'base64'));

export async function openToolRuntime(
  deployment: GoAgentRuntimeDeployment,
  turnId: string,
  json: string,
): Promise<{ run: ToolRunFacts; step: ToolStepFacts }> {
  const { run, step } = runtimeSchema.parse(JSON.parse(json));
  return {
    run: await openToolRun(deployment, turnId, run),
    step: step as unknown as ToolStepFacts,
  };
}
