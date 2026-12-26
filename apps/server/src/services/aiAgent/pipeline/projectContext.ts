import type { LobeChatDatabase } from '@lobechat/database';
import {
  buildCoordinatorHandoffPrompt,
  buildProjectContextPrompt,
  HETERO_ARTBOARD_RULES,
} from '@lobechat/prompts';
import debug from 'debug';

import { ProjectModel } from '@/database/models/project';

import type { AgentShareGate } from '../shareGate/types';
import { readProjectRunnersContext } from './projectRunners';

const log = debug('lobe-server:ai-agent-service');

/** Open work is anything a member may still act on. */
const CLOSED_TASK_STATUSES = new Set(['canceled', 'completed']);
/** Enough for the coordinator to plan from without crowding the turn. */
const MAX_LISTED_TASKS = 20;

export interface ProjectContextDeps {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * The project context injected into every turn of a run inside a project.
 * Read live each turn — the coordinator's own systemRole only carries its
 * identity, so renames and membership changes reach it immediately. A failed
 * read leaves the turn without the block rather than failing it.
 */
export const buildRunProjectContextPrompt = async (
  deps: ProjectContextDeps,
  projectId: string | undefined,
  agentId: string,
  options: { channelMessaging?: boolean; coordinationRules?: boolean } = {},
): Promise<string | undefined> => {
  if (!projectId) return;

  try {
    const projectModel = new ProjectModel(deps.db, deps.userId, deps.workspaceId);
    const [project, members, knowledgeBases, tasks, place] = await Promise.all([
      projectModel.findById(projectId),
      projectModel.listAgents(projectId),
      projectModel.listKnowledgeBases(projectId),
      projectModel.listTasks(projectId),
      // Where the work can run and what each runner prepares, so the agent can
      // say where a task belongs; a failed read leaves only this part out.
      readProjectRunnersContext(deps, projectId).catch(() => ({})),
    ]);
    if (!project) return;
    const [resolvedProject] = await projectModel.resolveCoordinatorAgents([project]);

    const openTasks = (tasks ?? []).filter((task) => !CLOSED_TASK_STATUSES.has(task.status));
    return buildProjectContextPrompt({
      channelMessaging: options.channelMessaging,
      coordinationRules: options.coordinationRules,
      currentAgentId: agentId,
      environment: 'environment' in place ? place.environment : undefined,
      knowledgeBases: (knowledgeBases ?? [])
        .filter(({ binding }) => binding.enabled)
        .map(({ knowledgeBase }) => ({
          description: knowledgeBase.description,
          id: knowledgeBase.id,
          name: knowledgeBase.name,
        })),
      members: (members ?? [])
        .filter(({ binding }) => binding.enabled)
        .map(({ agent, binding }) => ({
          agentId: agent.id,
          name: agent.name,
          responsibility: binding.responsibility,
          role: binding.role,
          title: agent.title,
        })),
      openTasks: openTasks.slice(0, MAX_LISTED_TASKS).map((task) => ({
        assigneeAgentId: task.assigneeAgentId,
        identifier: task.identifier,
        name: task.name,
        priority: task.priority,
        status: task.status,
      })),
      project: resolvedProject,
      runners: 'runners' in place ? place.runners : undefined,
      totalOpenTasks: openTasks.length,
    });
  } catch (error) {
    log('execAgent: failed to build project context for %s: %O', projectId, error);
    return;
  }
};

/**
 * For a run outside any project: when the agent coordinates exactly one project, the
 * hand-off rules for it, so "have Cook do this" asked in an unbound Channel still lands
 * in that project's group Channel instead of a private conversation. The conversation
 * stays outside the project (no binding, no full context); an agent leading several
 * projects gets nothing, since which one is meant cannot be told.
 */
export const buildCoordinatorHandoffContext = async (
  deps: ProjectContextDeps,
  agentId: string,
  shareGate?: AgentShareGate,
): Promise<string | undefined> => {
  // A share visitor's run acts as the creator but never enters the creator's projects.
  if (shareGate) return;

  try {
    const projectModel = new ProjectModel(deps.db, deps.userId, deps.workspaceId);
    const coordinated = await projectModel.listCoordinatedBy(agentId, 2);
    if (coordinated.length !== 1) return;
    return buildCoordinatorHandoffPrompt({ project: coordinated[0] });
  } catch (error) {
    log('execAgent: failed to build coordinator hand-off context for %s: %O', agentId, error);
    return;
  }
};

/**
 * The same project context for a heterogeneous (CLI) agent's system context,
 * which has no context engine to wrap it and no LobeHub task tools to follow
 * delegation rules with. It carries the artboard rules instead: a CLI agent
 * reaches the project's artboard only through `lh artboard`.
 */
export const buildHeteroProjectContext = async (
  deps: ProjectContextDeps,
  projectId: string | undefined,
  agentId: string,
): Promise<string | undefined> => {
  const prompt = await buildRunProjectContextPrompt(deps, projectId, agentId, {
    coordinationRules: false,
  });
  return prompt && `<project_context>\n${prompt}\n${HETERO_ARTBOARD_RULES}\n</project_context>`;
};
