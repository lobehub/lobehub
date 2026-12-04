import { agentIdentityLabel } from '@lobechat/types';

import type { TaskSummary } from '../task';
import { priorityLabel, statusIcon } from '../task';

export interface ProjectContextMember {
  agentId: string;
  /** The agent's personal name; the label leads with it, `title` follows as its role. */
  name?: string | null;
  responsibility?: string | null;
  role?: string | null;
  title?: string | null;
}

export interface ProjectContextKnowledgeBase {
  description?: string | null;
  id: string;
  name: string;
}

export interface ProjectContextTask extends TaskSummary {
  assigneeAgentId?: string | null;
}

/** One place the project's work can run, in the project's priority order. */
export type ProjectContextRunner =
  | { kind: 'sandbox' }
  | {
      kind: 'device';
      name: string;
      /** Whether the device is connected now; absent when presence is unknown. */
      online?: boolean;
      /** The workspace folder on the device the code is prepared in. */
      path: string;
      platform?: string | null;
    };

/** What every runner prepares before work starts: the project's environment. */
export interface ProjectContextEnvironment {
  bootstrapCommand?: string;
  /** Names only, never values: they are set in the cloud sandbox and nowhere else. */
  envNames?: string[];
  /** Free-text notes on what a run needs from a machine. */
  notes?: string;
  repositories: { folder?: string; ref?: string; setupCommand?: string; url: string }[];
}

export interface ProjectContextPromptInput {
  /**
   * Whether the run can message Agents in other Channels (`lobe-channel`, only injected into
   * Channel runs and not discoverable elsewhere), so the rules may point hand-offs there.
   */
  channelMessaging?: boolean;
  /**
   * Whether the coordinator gets the delegation rules. They name LobeHub task
   * tools, so a runtime without them (a CLI agent) leaves them out.
   */
  coordinationRules?: boolean;
  /** The agent this run executes as. */
  currentAgentId: string;
  /** The project's environment; absent when it could not be read. */
  environment?: ProjectContextEnvironment;
  knowledgeBases: ProjectContextKnowledgeBase[];
  /** Enabled members, coordinator included. */
  members: ProjectContextMember[];
  /** Open tasks (not completed or canceled), most relevant first. */
  openTasks: ProjectContextTask[];
  project: {
    coordinatorAgentId: string;
    description?: string | null;
    /** Matches the `projectId` `listChannels` gives the project's own Channels. */
    id?: string;
    /** Absent for a project that numbers its tasks with the scope's default prefix. */
    identifier?: string | null;
    name: string;
    status: string;
  };
  /** Where the work can run, in priority order; absent when it could not be read. */
  runners?: ProjectContextRunner[];
  /** Count of every open task, which may exceed `openTasks`. */
  totalOpenTasks: number;
}

const runnerLine = (runner: ProjectContextRunner, index: number) => {
  if (runner.kind === 'sandbox')
    return `  ${index + 1}. Cloud sandbox — a temporary cloud machine, removed after use; the environment variables are set here`;
  const presence =
    runner.online === undefined ? 'presence unknown' : runner.online ? 'online' : 'offline';
  const platform = runner.platform ? `${runner.platform}, ` : '';
  return `  ${index + 1}. Device "${runner.name}" (${platform}${presence}) — workspace folder: ${runner.path}`;
};

/** The runners and the environment they prepare, for an agent that picks where to work. */
const runnersAndEnvironment = (
  runners: ProjectContextRunner[] | undefined,
  environment: ProjectContextEnvironment | undefined,
) => {
  const lines: string[] = [];
  if (runners && runners.length > 0) {
    lines.push(
      '<runners hint="Where this project\'s work can run, in the project\'s priority order. A new conversation starts on the first one that can take it.">',
      ...runners.map(runnerLine),
      '</runners>',
    );
  }
  if (!environment) return lines;
  const notes = environment.notes?.trim();
  const setup = environment.bootstrapCommand?.trim();
  if (environment.repositories.length === 0 && !setup && !notes && !environment.envNames?.length)
    return lines;
  lines.push(
    '<environment hint="What a runner prepares before work. On a device, work inside its workspace folder: reuse a checkout of the repository already there with a new git worktree, otherwise clone it there; never touch files outside the folder.">',
  );
  if (environment.repositories.length > 0) {
    lines.push('  <repositories>');
    for (const repository of environment.repositories) {
      const details = [
        repository.ref && `ref ${repository.ref}`,
        repository.folder && `folder ${repository.folder}`,
        repository.setupCommand?.trim() && `setup: ${repository.setupCommand.trim()}`,
      ].filter(Boolean);
      lines.push(`    - ${repository.url}${details.length > 0 ? ` (${details.join('; ')})` : ''}`);
    }
    lines.push('  </repositories>');
  }
  if (setup) lines.push(`  <setup>${setup}</setup>`);
  if (environment.envNames?.length)
    lines.push(
      `  <variables only_in="cloud sandbox">${environment.envNames.join(', ')}</variables>`,
    );
  if (notes)
    lines.push(
      `  <notes hint="What a run needs from a machine; weigh it when picking a runner">${notes}</notes>`,
    );
  lines.push('</environment>');
  return lines;
};

/** A member as it is addressed, so a named agent recognises itself when called by name. */
const memberLabel = (member?: ProjectContextMember) =>
  member ? `${agentIdentityLabel(member, '(untitled agent)')} (${member.agentId})` : undefined;

const COORDINATOR_RULES = [
  '<coordination_rules>',
  '- You coordinate this project. Answer conversational questions yourself; do not turn every message into a task.',
  '- When the user asks for work that should be planned, split or handed off, create tasks with `createTask` / `createTasks`. Tasks you create belong to this project automatically.',
  '- Delegate by setting `assigneeAgentId` to the member whose role and responsibility fit. Only the members listed above can be assigned; leave it empty to keep the task yourself. Run a task with `runTask` when the user wants it started now.',
  "- Search the project knowledge before answering questions about the project's own material.",
  '</coordination_rules>',
];

/**
 * In a Channel, a hand-off is relayed in the project's group Channel before it becomes a task:
 * the team works there, sees it and picks it up later, even when the person asked the
 * coordinator in a direct conversation.
 */
const CHANNEL_HANDOFF_RULES = [
  "- When the user asks you to have a member do something, hand work off or pass a message on, relay it in the project's group Channel, wherever the user asked you (a direct conversation included): find it with `listChannels` (`kind` group, `projectId` this project's id, the member among its Agents; the first such when several), then `postMessage` to it with `@` and the member's name followed by a self-contained request, which wakes the member to answer there. When you are answering in that Channel already, put the @mention in your answer instead. Do not @mention it only where you are answering, and do not create a task for it.",
  '- Only when no group Channel of this project has that member, send the request to the member privately with `sendMessage`.',
  '- Then tell the user in one short sentence where you passed it on.',
];

const CHANNEL_COORDINATOR_RULES = [
  '<coordination_rules>',
  '- You coordinate this project. Answer conversational questions yourself; do not turn every message into a task.',
  ...CHANNEL_HANDOFF_RULES,
  '- Create tasks with `createTask` / `createTasks` only when the user asks for a task, or the work has to be tracked beyond this conversation: scheduled or recurring, split into several assignments, or followed through a review. Tasks you create belong to this project automatically; delegate by setting `assigneeAgentId` to a member listed above, and run one with `runTask` when the user wants it started now.',
  "- Search the project knowledge before answering questions about the project's own material.",
  '</coordination_rules>',
];

/**
 * Live context for a run inside a project: who works here, what knowledge is
 * linked, and what is still open. Rebuilt every turn so renames and membership
 * changes never go stale; the coordinator also gets its delegation rules. The
 * context engine wraps it in `<project_context>`.
 */
export const buildProjectContextPrompt = (input: ProjectContextPromptInput): string => {
  const {
    channelMessaging = false,
    coordinationRules = true,
    currentAgentId,
    environment,
    knowledgeBases,
    members,
    openTasks,
    project,
    runners,
    totalOpenTasks,
  } = input;
  const isCoordinator = project.coordinatorAgentId === currentAgentId;
  const membersById = new Map(members.map((member) => [member.agentId, member]));

  const lines: string[] = [
    `<project${project.id ? ` id="${project.id}"` : ''}${project.identifier ? ` identifier="${project.identifier}"` : ''} status="${project.status}">${project.name}</project>`,
  ];
  if (project.description?.trim()) {
    lines.push(`<description>${project.description.trim()}</description>`);
  }

  lines.push('<members>');
  for (const member of members) {
    const details = [
      member.agentId === project.coordinatorAgentId ? 'coordinator' : member.role,
      member.responsibility,
    ].filter(Boolean);
    const you = member.agentId === currentAgentId ? ' [you]' : '';
    lines.push(
      `  - ${memberLabel(member)}${details.length > 0 ? `: ${details.join(' — ')}` : ''}${you}`,
    );
  }
  lines.push('</members>');

  if (knowledgeBases.length > 0) {
    lines.push(
      '<knowledge_bases hint="Searchable with the knowledge base tools by every agent in this project">',
    );
    for (const knowledgeBase of knowledgeBases) {
      const description = knowledgeBase.description?.trim();
      lines.push(
        `  - ${knowledgeBase.name} (${knowledgeBase.id})${description ? `: ${description}` : ''}`,
      );
    }
    lines.push('</knowledge_bases>');
  }

  lines.push(...runnersAndEnvironment(runners, environment));

  lines.push(`<open_tasks total="${totalOpenTasks}">`);
  if (openTasks.length === 0) lines.push('  (none)');
  for (const task of openTasks) {
    const assignee = task.assigneeAgentId
      ? (memberLabel(membersById.get(task.assigneeAgentId)) ?? task.assigneeAgentId)
      : 'unassigned';
    lines.push(
      `  ${task.identifier} (id: ${task.id}) ${statusIcon(task.status)} ${task.status}  [${priorityLabel(task.priority)}]  ${task.name || '(unnamed)'} — ${assignee}`,
    );
  }
  if (totalOpenTasks > openTasks.length) {
    lines.push(`  … and ${totalOpenTasks - openTasks.length} more`);
  }
  lines.push('</open_tasks>');

  if (isCoordinator && coordinationRules)
    lines.push(...(channelMessaging ? CHANNEL_COORDINATOR_RULES : COORDINATOR_RULES));

  return lines.join('\n');
};

export interface CoordinatorHandoffPromptInput {
  project: { id: string; name: string };
}

/**
 * The hand-off rules alone, for a project's coordinator answering in a Channel that
 * belongs to no project. Asking it to have a member do something there must still
 * reach the project's group Channel rather than a private conversation. The rest of
 * the project context stays out: the conversation is not in the project, so tasks
 * created here would not belong to it.
 */
export const buildCoordinatorHandoffPrompt = ({ project }: CoordinatorHandoffPromptInput): string =>
  [
    `<project id="${project.id}" relation="you coordinate it; this conversation is not part of it">${project.name}</project>`,
    '<coordination_rules>',
    ...CHANNEL_HANDOFF_RULES,
    '</coordination_rules>',
  ].join('\n');
