import {
  type AgentState,
  selectOperationToolSet,
  selectUserInterventionConfig,
} from '@lobechat/agent-runtime';
import { LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import { builtinTools } from '@lobechat/builtin-tools';
import { ChannelIdentifier } from '@lobechat/const';
import {
  buildStepSkillDelta,
  buildStepToolDelta,
  type OperationToolSet,
  type ResolvedSkillSet,
  type ResolvedToolSet,
  SkillResolver,
  type ToolDiscoveryConfig,
  ToolNameResolver,
  ToolResolver,
} from '@lobechat/context-engine';

import type { ExecutionPlan } from '@/helpers/executionTarget';

import type { RuntimeExecutorContext } from '../context';
import { buildToolDiscoveryConfig, log } from '../executorHelpers';
import { resolveRunActiveDeviceId } from '../executors/resolveRunActiveDeviceId';

export interface ServerCallLlmTooling {
  /**
   * The device actually routed for this run, if any (same single-track gate
   * `buildStepToolDelta` uses below). Exposed so callers building prompt
   * template variables can tell whether `runCommand`/`execScript` will
   * execute on a device instead of falling back to the cloud sandbox —
   * `resolved.enabledToolIds.includes('lobe-cloud-sandbox')` alone doesn't
   * cover it, since Skills' sandbox fallback applies whenever no device is
   * routed, independent of whether the dedicated Cloud Sandbox tool is
   * offered.
   */
  activeDeviceId?: string;
  /**
   * The run's resolved execution target (`local`/`device`/`sandbox`/`auto`/
   * `none`), straight from `state.plan.execution.target`. Exposed
   * alongside `activeDeviceId` because `'auto'` is the one target where a
   * device can be routed (`activeDeviceId` set) while the cloud sandbox is
   * *also* reachable — see `AgentToolsEngine`'s `agentModeRules` gate for
   * `lobe-cloud-sandbox`, which allows it for `'auto'` regardless of routing.
   */
  executionTarget?: ExecutionPlan['target'];
  resolved: ResolvedToolSet;
  resolvedSkills?: ResolvedSkillSet;
  toolDiscoveryConfig?: ToolDiscoveryConfig;
  tools?: ResolvedToolSet['tools'];
}

/**
 * Tool-call names of the APIs that always wait for a person
 * (`humanIntervention: 'always'`: asking the user, the secure credential form…).
 *
 * A run nobody can answer (headless: bots, cron, CLI, sub-agents; or one marked
 * `unattended`) turns every such call into a `human_intervention_unavailable`
 * refusal, so offering them only makes the model burn steps on calls that can
 * never succeed — a Feishu bot asked for the same credential form three times
 * in a row. Only the static policy is read: a dynamic resolver may still decide
 * `never` for the actual arguments, so those APIs stay.
 */
const collectAlwaysInterventionToolNames = (resolved: ResolvedToolSet): Set<string> => {
  const nameResolver = new ToolNameResolver();
  const names = new Set<string>();
  for (const [identifier, manifest] of Object.entries(resolved.manifestMap)) {
    for (const api of manifest.api ?? []) {
      if (api.humanIntervention === 'always')
        names.add(nameResolver.generate(identifier, api.name, manifest.type));
    }
  }
  return names;
};

/**
 * Swap in a tool's own instructions for what an unattended run kept of it, where the tool provides
 * them (`resolveRestrictedManifest` with `unattended`): `lobe-creds` sends the model to the
 * Channel's credential card instead of the secure form, or, with no Channel, to say what is
 * missing. Tools without such instructions keep ToolResolver's: the full text plus the APIs this
 * run does not offer.
 */
const applyUnattendedInstructions = (resolved: ResolvedToolSet): ResolvedToolSet => {
  const channelApis = resolved.promptManifestMap[ChannelIdentifier]?.api.map(({ name }) => name);
  let promptManifestMap = resolved.promptManifestMap;
  for (const [identifier, manifest] of Object.entries(resolved.promptManifestMap)) {
    if (manifest.api.length === resolved.manifestMap[identifier]?.api.length) continue;
    const restricted = builtinTools
      .find((tool) => tool.identifier === identifier)
      ?.resolveRestrictedManifest?.({
        allowedApiNames: manifest.api.map(({ name }) => name),
        channelApis: channelApis ?? [],
        restriction: 'unattended',
      });
    if (!restricted?.systemRole) continue;
    if (promptManifestMap === resolved.promptManifestMap)
      promptManifestMap = { ...promptManifestMap };
    promptManifestMap[identifier] = { ...manifest, systemRole: restricted.systemRole };
  }
  return promptManifestMap === resolved.promptManifestMap
    ? resolved
    : { ...resolved, promptManifestMap };
};

const cannotWaitForHuman = (state: AgentState): boolean => {
  const intervention = selectUserInterventionConfig(state);
  return intervention?.approvalMode === 'headless' || !!intervention?.unattended;
};

export const resolveServerCallLlmTooling = (
  ctx: Pick<RuntimeExecutorContext, 'operationId' | 'stepIndex'>,
  state: AgentState,
  allowedToolNames?: string[],
): ServerCallLlmTooling => {
  // Resolve tools via ToolResolver (unified tool injection).
  //
  // Resolve device policy first, then activate only tools already allowed by
  // the operation snapshot. Routing a device must not widen that tool pool.
  const activeDeviceId = resolveRunActiveDeviceId(state);
  const executionPlan = state.plan?.execution as ExecutionPlan | undefined;
  const executionTarget = executionPlan?.target;
  const operationToolSet: OperationToolSet = selectOperationToolSet(state);

  const stepDelta = buildStepToolDelta({
    // A device the user picked has local-system enabled at run start (`resolveToolRules`); one
    // routed by `auto` leaves it discoverable. Only a device selected mid-run (or a legacy
    // operation without a plan) activates its functions here.
    activeDeviceId:
      !executionPlan || executionPlan.kind === 'device-unrouted' ? activeDeviceId : undefined,
    enabledToolIds: operationToolSet.enabledToolIds,
    forceFinish: state.forceFinish,
    // Device activation cannot widen the operation's allowed tool pool.
    localSystemManifest: operationToolSet.manifestMap['lobe-local-system'],
    operationManifestMap: operationToolSet.manifestMap,
  });

  const toolResolver = new ToolResolver();
  let resolved: ResolvedToolSet = toolResolver.resolve(
    operationToolSet,
    stepDelta,
    state.activatedStepTools ?? [],
    allowedToolNames,
  );

  // Resolved per step (not once per operation) so tools the activator loads
  // mid-run are covered too.
  if (cannotWaitForHuman(state)) {
    const humanOnly = collectAlwaysInterventionToolNames(resolved);
    if (resolved.tools.some((tool) => humanOnly.has(tool.function.name))) {
      resolved = applyUnattendedInstructions(
        toolResolver.resolve(
          operationToolSet,
          stepDelta,
          state.activatedStepTools ?? [],
          resolved.tools.map((tool) => tool.function.name).filter((name) => !humanOnly.has(name)),
        ),
      );
    }
  }

  const tools = resolved.tools.length > 0 ? resolved.tools : undefined;
  // Keep <available_tools> anchored to the operation's starting enabledToolIds
  // as long as the activator remains active this step (e.g. not stripped by
  // forceFinish). Dropping newly activated tools mid-operation mutates the
  // before-first-user context message and invalidates the prompt-cache prefix;
  // the next operation starts with them already in `operationToolSet.enabledToolIds`.
  const toolDiscoveryConfig = resolved.enabledToolIds.includes(LobeActivatorIdentifier)
    ? buildToolDiscoveryConfig(operationToolSet, operationToolSet.enabledToolIds)
    : undefined;

  if (stepDelta.activatedTools.length > 0) {
    log(
      `[${ctx.operationId}:${ctx.stepIndex}] ToolResolver injected %d step-level tools: %o`,
      stepDelta.activatedTools.length,
      stepDelta.activatedTools.map((tool) => tool.id),
    );
  }

  // Resolve skills via SkillResolver (unified skill injection).
  const skillResolver = new SkillResolver();
  const stepSkillDelta = buildStepSkillDelta();
  const resolvedSkills = state.plan?.skills
    ? skillResolver.resolve(state.plan?.skills, stepSkillDelta, state.activatedStepSkills ?? [])
    : undefined;

  return {
    activeDeviceId,
    executionTarget,
    resolved,
    resolvedSkills,
    toolDiscoveryConfig,
    tools,
  };
};
