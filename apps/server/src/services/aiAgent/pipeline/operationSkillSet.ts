import { builtinSkills, LobeHubIdentifier } from '@lobechat/builtin-skills';
import { getAgentScopedBuiltinSkills } from '@lobechat/builtin-skills/agentScoped';
import type { OperationSkillSet } from '@lobechat/context-engine';
import { mentionsTopic } from '@lobechat/context-engine';
import type { LobeChatDatabase } from '@lobechat/database';
import { assembleSkillPool } from '@lobechat/mecha';
import { resourcesTreePrompt } from '@lobechat/prompts';
import {
  type BuiltinSkill,
  FILESYSTEM_SKILL_SELECTION_PREFIX,
  getActivePluginIds,
  getConnectorMode,
} from '@lobechat/types';
import debug from 'debug';

import { filterSkillsByShareGate } from '@/business/server/agent-share/gate';
import {
  type BusinessConnectorSkillIds,
  resolveBusinessConnectorSkillIds,
} from '@/business/server/connectorSkills';
import type { AgentModel } from '@/database/models/agent';
import { AgentSkillModel } from '@/database/models/agentSkill';
import { TaskModel } from '@/database/models/task';
import { isDeviceCapablePlan } from '@/helpers/executionTarget';
import { resolvePlatformAgentSkillIds } from '@/server/services/agent/platformAgent';
import type { AgentDocumentsService } from '@/server/services/agentDocuments';
import { loadBusinessConnectorSkills } from '@/server/services/businessConnectorSkills';
import { readTaskSkillIds, UserSkillService } from '@/server/services/userSkill';

import type { ExecRunContext, ResolvedWorkspaceInit } from '../types';
import type { ToolDiscoveryResult } from './toolDiscovery';

const log = debug('lobe-server:ai-agent-service');

export interface OperationSkillSetDeps {
  agentDocumentsService: AgentDocumentsService;
  agentModel: AgentModel;
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

export interface OperationSkillSetInput {
  activeDeviceId: ToolDiscoveryResult['activeDeviceId'];
  agentConfig: ExecRunContext['agentConfig'];
  agentPlugins: ToolDiscoveryResult['agentPlugins'];
  /**
   * Library skills the agent set to `auto`. A library skill is opt-in per
   * agent, so one that is neither here nor pinned / selected is not listed.
   */
  autoSkillIds: string[];
  /**
   * The run has the cloud sandbox tool (`lobe-cloud-sandbox` in its enabled
   * tools) — where connector CLIs get the user's credentials. Passed to the
   * business connector skill decision ({@link resolveConnectorSkillIds}).
   */
  cloudSandboxAvailable?: boolean;
  /** The run can activate Computer Use on a connected computer. */
  computerUseAvailable?: boolean;
  /** Tri-state disabled plugin identifiers — excluded from the skill pool. */
  disabledPluginIds: string[];
  executionPlan: ToolDiscoveryResult['executionPlan'];
  implicitBuiltinSkillIds?: readonly string[];
  prompt: ExecRunContext['prompt'];
  resolvedAgentId: ExecRunContext['resolvedAgentId'];
  /**
   * Skills the user selected in this topic, from this turn's request and the
   * `metadata.selectedSkillIds` of earlier user turns (see
   * {@link collectSelectedSkillIds}). Injected with their bodies like pinned skills.
   */
  selectedSkillIds: string[];
  shareGate: ExecRunContext['shareGate'];
  /** The Task this run executes; the skills it names are trusted for this run. */
  taskId?: string;
  workspaceInit: ResolvedWorkspaceInit;
}

/**
 * The skills the user selected anywhere in this topic so far: the current
 * request's selection plus every earlier user turn's persisted
 * `metadata.selectedSkillIds`. Deduplicated, in first-selected order.
 *
 * Reading the history keeps a selected skill injected on later turns, which
 * the client runtime achieves by persisting the skill body into the message.
 */
export const collectSelectedSkillIds = (
  historyMessages: ReadonlyArray<{
    metadata?: { selectedSkillIds?: unknown } | null;
    role: string;
  }>,
  current: readonly string[] = [],
): string[] => {
  const ids: string[] = [];
  for (const message of historyMessages) {
    if (message.role !== 'user') continue;
    const persisted = message.metadata?.selectedSkillIds;
    if (!Array.isArray(persisted)) continue;
    for (const id of persisted) if (typeof id === 'string') ids.push(id);
  }
  return [...new Set([...ids, ...current])];
};

/**
 * The business connector skills ({@link loadBusinessConnectorSkills}); the
 * business build supplies them, the open-source build has none. A failed load
 * leaves the run without them, which is safe: a skill that is not in the pool
 * cannot be listed or activated.
 */
export const loadConnectorSkills = async (): Promise<BuiltinSkill[]> => {
  try {
    return await loadBusinessConnectorSkills();
  } catch (error) {
    log('execAgent: failed to load business connector skills: %O', error);
    return [];
  }
};

/**
 * Which of the loaded business connector skills this run is offered or
 * withheld; the business build decides. A failed decision withholds every one
 * of them: a skill whose connector state is unknown must not be offered.
 */
export const resolveConnectorSkillIds = async (
  deps: Pick<OperationSkillSetDeps, 'db' | 'userId' | 'workspaceId'>,
  skills: readonly BuiltinSkill[],
  facts: {
    agentId?: string;
    /** The running platform agent's `skills`; empty for any other agent. */
    agentSkillIds: string[];
    agentSlug?: string;
    cloudSandboxAvailable: boolean;
    computerUseAvailable?: boolean;
    isConnectorEnabled: (identifier: string) => boolean;
    isShareRun: boolean;
    skillActivateMode?: 'auto' | 'manual';
  },
): Promise<BusinessConnectorSkillIds> => {
  if (skills.length === 0) return { offered: [], withheld: [] };
  try {
    return await resolveBusinessConnectorSkillIds({
      db: deps.db,
      userId: deps.userId,
      workspaceId: deps.workspaceId,
      ...facts,
    });
  } catch (error) {
    log('execAgent: failed to resolve business connector skills: %O', error);
    return { offered: [], withheld: skills.map((skill) => skill.identifier) };
  }
};

/**
 * Stage 18 of {@link AiAgentService.execAgent}: build the OperationSkillSet via SkillEngine.
 *
 * Combines builtin skills + user DB skills + agent-document skill bundles,
 * filters by platform via enableChecker, and pairs with agent's enabled
 * plugin IDs for downstream SkillResolver consumption.
 *
 * Returns `undefined` when any source fails to load; the run then proceeds
 * without a skill set, as it did before this stage was extracted.
 */
export const buildOperationSkillSet = async (
  deps: OperationSkillSetDeps,
  input: OperationSkillSetInput,
): Promise<OperationSkillSet | undefined> => {
  const {
    activeDeviceId,
    agentConfig,
    agentPlugins,
    autoSkillIds,
    cloudSandboxAvailable,
    computerUseAvailable,
    disabledPluginIds,
    executionPlan,
    prompt,
    resolvedAgentId,
    selectedSkillIds,
    shareGate,
    taskId,
    workspaceInit,
  } = input;

  try {
    // Started first: they are independent of every read below. The business
    // skills are loaded once for this operation and the decision runs on them.
    const businessSkillsPromise = loadConnectorSkills();
    const connectorSkillsPromise = Promise.all([
      businessSkillsPromise,
      resolvePlatformAgentSkillIds(agentConfig.slug),
    ]).then(([skills, agentSkillIds]) =>
      resolveConnectorSkillIds(deps, skills, {
        agentId: resolvedAgentId,
        agentSkillIds,
        agentSlug: agentConfig.slug ?? undefined,
        cloudSandboxAvailable: cloudSandboxAvailable ?? false,
        computerUseAvailable: computerUseAvailable ?? false,
        // The agent's connector switch, read the way the Tools page writes it.
        isConnectorEnabled: (identifier) =>
          getConnectorMode(agentConfig.plugins, identifier, agentConfig.chatConfig) === 'auto',
        isShareRun: !!shareGate,
        skillActivateMode: agentConfig.chatConfig?.skillActivateMode,
      }),
    );
    const injectedSkillIds = new Set(
      selectedSkillIds.filter((id) => !id.startsWith(FILESYSTEM_SKILL_SELECTION_PREFIX)),
    );

    // The remaining reads are independent of one another and of the awaits
    // below, so they start together; each is awaited where it stood, under
    // a no-op handler until then, so an early failure is never unhandled
    // and still surfaces (as `undefined`, below) at its original point.
    const started = <T>(task: Promise<T>): Promise<T> => {
      task.catch(() => undefined);
      return task;
    };
    // With the run's agent, the registry also returns the skills this agent
    // owns (`ownerAgentId`); without it, the library alone.
    const skillModel = new AgentSkillModel(deps.db, deps.userId, deps.workspaceId, resolvedAgentId);
    const dbSkillsPromise = started(skillModel.findAll());
    const agentSkillsPromise = started(deps.agentDocumentsService.getAgentSkills(resolvedAgentId));
    // The caller's agent visibility gates the private skill library. The
    // resolved agent config already carries it; only a config without one
    // falls back to reading it at its original point below.
    const userSkills =
      deps.workspaceId && !agentConfig.visibility
        ? undefined
        : new UserSkillService(
            deps.db,
            deps.userId,
            deps.workspaceId,
            deps.workspaceId ? agentConfig.visibility : undefined,
          );
    const listedPromise = userSkills
      ? started(userSkills.listCatalog({ includeGenerated: false }))
      : undefined;
    const taskSkillIdsPromise = started(
      (async () =>
        taskId
          ? readTaskSkillIds(
              (await new TaskModel(deps.db, deps.userId, deps.workspaceId).findById(taskId))
                ?.config,
            )
          : [])(),
    );
    // Business connector skills join the builtin source: same precedence, same
    // device gate, listed only when offered, turned on or selected.
    // Agent-scoped builtin skills (e.g. Skill Curator's `skill-curation`) join only the run
    // of the builtin agent they belong to; every other run never sees them.
    const builtinMetas = [
      ...builtinSkills,
      ...getAgentScopedBuiltinSkills(agentConfig.slug),
      ...(await businessSkillsPromise),
    ].map((s) => ({
      // A private skill is never injected from here: the set is persisted with the run and
      // the message. It loads through `activateSkill`, like an unselected one.
      content: injectedSkillIds.has(s.identifier) && !s.contentPrivate ? s.content : undefined,
      description: s.description,
      identifier: s.identifier,
      name: s.name,
    }));
    const { data: dbSkills } = await dbSkillsPromise;

    // Only a topic selection requests a body up front. A saved (legacy)
    // pin, like auto, advertises the skill for on-demand activation.
    const pinnedSkillIds = new Set(getActivePluginIds(agentConfig.plugins));
    const pinnedDbSkillIds = dbSkills
      .filter((s) => injectedSkillIds.has(s.identifier))
      .map((s) => s.id);
    const pinnedDbContent = new Map(
      (pinnedDbSkillIds.length ? await skillModel.findByIds(pinnedDbSkillIds) : []).map((s) => {
        const hasResources = !!(s.resources && Object.keys(s.resources).length > 0);
        const content =
          hasResources && s.resources
            ? `${s.content ?? ''}\n\n${resourcesTreePrompt(s.name, s.resources)}`
            : (s.content ?? undefined);
        return [s.id, content] as const;
      }),
    );
    const toDbMeta = (s: (typeof dbSkills)[number]) => ({
      content: pinnedDbContent.get(s.id),
      description: s.description ?? '',
      identifier: s.identifier,
      name: s.name,
    });

    // Skills the agent owns belong to it: always listed for its own runs, like
    // agent-document skills, with no per-agent opt-in. Library skills stay
    // opt-in per agent (the `db` group). On a name both define, the agent's own
    // skill wins — `activateSkill` resolves the name the same way
    // (`AgentSkillModel.findByName`) — so the library one is not listed.
    const ownedSkills = dbSkills.filter((s) => !!s.ownerAgentId);
    const ownedNames = new Set(ownedSkills.map((s) => s.name.toLowerCase()));
    const ownedIdentifiers = new Set(ownedSkills.map((s) => s.identifier));
    const dbMetas = dbSkills
      .filter((s) => !s.ownerAgentId && !ownedNames.has(s.name.toLowerCase()))
      .map(toDbMeta);
    const ownedSkillMetas = ownedSkills.map(toDbMeta);

    // Agent-document skill bundles surfaced as runtime skills via the shared
    // `getAgentSkills` source of truth (prefix + index-child resolution lives
    // there; see `AgentDocumentsService.getAgentSkills`). Identifier is
    // prefixed (`agent-skills:<filename>`) so it can't collide with builtin
    // / DB skill names, and we re-use it as `name` so the prompt's
    // `<skill name="...">` line and the model's `activateSkill(name)` call
    // carry the same value. A registry skill the agent owns uses the same
    // identifier prefix; where both exist the registry row is the skill.
    const agentSkills = await agentSkillsPromise;
    const agentSkillMetas = agentSkills
      .filter((skill) => !ownedIdentifiers.has(skill.identifier))
      .map((skill) => ({
        // `getAgentSkills` already resolves the bundle body, so pinned
        // agent-document skills inject directly without an extra fetch; only
        // attach it for the pinned subset to keep the payload lean.
        content: injectedSkillIds.has(skill.identifier) ? skill.content : undefined,
        description: skill.description,
        identifier: skill.identifier,
        name: skill.name,
      }));

    // The user's own skill library: listed to every run, and injected up front
    // when the agent pins one or the run names it in its plugins — a goal
    // batch's unit runs name the batch's plan skill that way.
    // The catalog carries no bodies; only the pinned / run-named skills read
    // theirs, so a library that grows with every batch stays cheap to list.
    // A workspace-public agent never reads its caller's private skills — every
    // user skill is private — so its runs see none of them.
    const resolvedUserSkills =
      userSkills ??
      new UserSkillService(
        deps.db,
        deps.userId,
        deps.workspaceId,
        await deps.agentModel.getAgentVisibility(resolvedAgentId),
      );
    // The skills the run's own Task names (a goal batch's plan) load even
    // through a public agent — and only those; nothing the model or a picker
    // supplies widens that.
    const taskSkillIds = await taskSkillIdsPromise;
    const namedUserSkills = await resolvedUserSkills.loadRuntimeSkills(
      [...injectedSkillIds, ...(agentPlugins ?? []), ...taskSkillIds],
      { trustedGenerated: taskSkillIds },
    );
    // Skills the system generated for one job (a goal batch's plan) are not
    // listed to every run — one accumulates per batch, so the query leaves them
    // out — only joined where the run pins or names them, as that batch's units
    // do. Those come in with their bodies.
    const listed = listedPromise
      ? await listedPromise
      : await resolvedUserSkills.listCatalog({ includeGenerated: false });
    const listedIds = new Set(listed.map((skill) => skill.identifier));
    const namedContent = new Map(
      namedUserSkills.map((skill) => [skill.identifier, skill.content] as const),
    );
    const userSkillMetas = [
      ...listed.map((skill) => ({
        content: namedContent.get(skill.identifier),
        description: skill.description,
        identifier: skill.identifier,
        name: skill.name,
      })),
      ...namedUserSkills
        .filter((skill) => !listedIds.has(skill.identifier))
        .map((skill) => ({
          content: skill.content,
          description: skill.description,
          identifier: skill.identifier,
          name: skill.name,
        })),
    ];

    // Exclude skills with `disable-model-invocation: true` or missing description
    // from automatic model discovery (<available_skills>), unless the user
    // explicitly invoked the skill in the conversation (`selectedSkillIds`).
    const selectedFilesystemSkillIds: string[] = [];
    const workspaceSelections = new Set(selectedSkillIds);
    const projectMetas = workspaceInit.workspace.skills.flatMap<
      OperationSkillSet['skills'][number]
    >((skill) => {
      const source = skill.scope === 'device' ? 'device' : 'project';
      const identifier = `${source}:${skill.name}`;
      const selected =
        workspaceSelections.has(identifier) ||
        workspaceSelections.has(FILESYSTEM_SKILL_SELECTION_PREFIX + skill.name);
      const description = skill.description?.trim() ?? '';
      if (!selected && (skill.disableModelInvocation || !description)) return [];

      if (selected) selectedFilesystemSkillIds.push(identifier);
      return [{ description, identifier, location: skill.path, name: skill.name, source }];
    });

    if (projectMetas.length) {
      log(
        'execAgent: workspace skills merged: %d (activeDeviceId=%s)',
        projectMetas.length,
        activeDeviceId ?? 'none',
      );
    }

    // Precedence, name dedupe, the disabled drop, the share allowlist and the
    // device-only builtin gate are the shared rules in `@lobechat/mecha`; this
    // pipeline supplies the four sources and the run's facts.
    //
    // A shared run only sees skills its share configuration allows —
    // `shareConfig.skillGrants`, the creator's explicit per-skill list, NOT the
    // tool picker (`filterSkillsByShareGate`). The pool is the FIRST
    // enforcement point, not the only one: `activateSkill` takes a
    // model-supplied name, so the skill runtime re-checks the same grant at
    // load time.
    const shareAllowedSkillIds = shareGate
      ? filterSkillsByShareGate(
          [
            ...projectMetas,
            ...dbMetas,
            ...ownedSkillMetas,
            ...agentSkillMetas,
            ...userSkillMetas,
            ...builtinMetas,
          ].map((skill) => skill.identifier),
          shareGate,
        )
      : undefined;

    // Whether a skill is PINNED is the agent's own configuration; the share
    // only decides whether the visitor may reach it. `agentPlugins` has already
    // been narrowed by the TOOL grants (`filterPluginsByShareGate` in
    // `toolDiscovery`), which drops a skill the creator granted as a skill
    // rather than as a tool — leaving it un-pinned for the visitor (no content
    // injection) and, under `manual` mode, dropped from the pool entirely. Add
    // back exactly the ids that are both genuinely pinned on the agent AND
    // allowed by this share's skill grants; nothing else widens.
    const shareEnabledSkillIds = shareAllowedSkillIds?.filter((id) => pinnedSkillIds.has(id)) ?? [];

    const connectorSkills = await connectorSkillsPromise;

    // Device-only builtin skills are gated on the run's execution plan, not
    // the compile-time `isDesktop` constant (always false on the server). Use
    // the device-CAPABLE plan rather than `activeDeviceId`: a
    // `device-unrouted` run lets the model pick a device mid-run, and this
    // skill set is built once per operation, so gating on the routed device
    // would hide the skill forever in those runs. Activation and loading
    // apply the same plan gate via `ToolExecutionContext.deviceCapable`; only
    // command execution is gated at the device tool layer.
    return assembleSkillPool(
      {
        agentSkills: [...ownedSkillMetas, ...agentSkillMetas, ...userSkillMetas],
        builtin: builtinMetas,
        db: dbMetas,
        project: projectMetas,
      },
      {
        // A library skill is opt-in per agent: the ones this agent set to
        // `auto` are listed, the ones it never turned on are not. A share's
        // skill grant is the creator opting the visitor in by name, so a
        // granted skill stays reachable without also being turned on.
        autoSkillIds: [...autoSkillIds, ...(shareAllowedSkillIds ?? [])],
        implicitBuiltinSkillIds: [
          ...(input.implicitBuiltinSkillIds ?? []),
          ...connectorSkills.offered,
        ],
        canExecuteOnDevice: executionPlan ? isDeviceCapablePlan(executionPlan) : false,
        disabledIds: [...disabledPluginIds, ...connectorSkills.withheld],
        // Selected skills join the enabled set so the resolver auto-activates
        // them; a share allowlist or a disabled entry still drops them above.
        enabledPluginIds: [
          ...new Set([
            ...(agentPlugins ?? []),
            ...shareEnabledSkillIds,
            ...injectedSkillIds,
            ...selectedFilesystemSkillIds,
          ]),
        ],
        shareAllowedIds: shareAllowedSkillIds,
        skillActivateMode: agentConfig.chatConfig?.skillActivateMode,
        // Reading another topic (`<refer_topic>` or a raw `tpc_` id) goes through `lh topic view`,
        // which the lobehub skill teaches.
        turnSkillIds: mentionsTopic([{ content: prompt ?? '' }]) ? [LobeHubIdentifier] : [],
      },
    );
  } catch (error) {
    log('execAgent: failed to build operationSkillSet: %O', error);
    return undefined;
  }
};
