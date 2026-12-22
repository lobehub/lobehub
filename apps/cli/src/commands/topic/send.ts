import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  type ChatTopicMetadata,
  type ExecAgentResult,
  isManagedCloudDevice,
  type ManagedDevicePhase,
} from '@lobechat/types';
import { generateEntityId } from '@lobechat/utils/entityId';
import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { queueLoopFollowUp, readLoopThread, startCliTurn } from '../../api/agentLoop';
import type { TrpcClient } from '../../api/client';
import { getTrpcClient } from '../../api/client';
import { resolveWorkspaceRef } from '../../api/workspaceRef';
import { resolveLocalDeviceId } from '../../utils/device';
import { outputJson } from '../../utils/format';
import { log } from '../../utils/logger';

/** Rounds of queue-or-start before giving up on a topic that keeps getting busy. */
const MAX_DELIVERY_ATTEMPTS = 3;

export interface ConversationSendResult {
  agentId: string;
  /**
   * Opened a new conversation and started its agent (`created`), started a run
   * of an existing conversation's agent (`started`), or queued behind its
   * running turn (`queued`).
   */
  delivery: 'created' | 'queued' | 'started';
  /**
   * The new conversation's cloud device was asleep: the server wakes it when it
   * routes the run there, and the agent starts once it is online.
   */
  deviceAsleep?: string;
  operationId?: string;
  threadId?: string;
  topicId: string;
  /**
   * The new conversation runs in a new git worktree of this repository, which
   * the device creates before the agent starts.
   */
  worktree?: {
    baseBranch?: string;
    repository: string;
    /** The device is offline: the worktree is created once it is back. */
    waitingForDevice?: boolean;
  };
}

/**
 * Deliver a message into another conversation and have its own agent act on
 * it, the way typing into that conversation's composer would: start a turn when
 * it is idle, or queue behind the running turn instead of interrupting it.
 *
 * When an agent runs this, its `LOBEHUB_OPERATION_ID` goes along, so the
 * server records that agent as the author (`metadata.agentSender`) — which is
 * what lets the receiving agent see who wrote and `lh message reply` to it.
 *
 * @throws with a message fit for the user when the send is refused
 */
export const sendToConversation = async (
  client: TrpcClient,
  params: { content: string; threadId?: string; topicId: string; workspaceId?: string },
): Promise<ConversationSendResult> => {
  const { content, threadId, topicId } = params;

  if (!threadId && topicId === process.env.LOBEHUB_TOPIC_ID) {
    throw new Error(
      `${topicId} is the conversation you are running in; answer here instead of sending to it.`,
    );
  }

  const topic = (await client.topic.getTopicDetail.query({ id: topicId })) as {
    agentId?: null | string;
    groupId?: null | string;
    metadata?: ChatTopicMetadata | null;
  } | null;
  if (!topic) throw new Error(`Topic ${topicId} not found in this workspace.`);
  if (topic.groupId) {
    throw new Error(
      `Topic ${topicId} is a group conversation; sending into groups is not supported yet.`,
    );
  }
  if (!topic.agentId)
    throw new Error(`Topic ${topicId} belongs to no agent, so nothing could act on it.`);

  const request: Record<string, any> = {
    agentId: topic.agentId,
    appContext: threadId ? { threadId, topicId } : { topicId },
    prompt: content,
    trigger: 'cli',
    // Nobody is at that conversation's composer to approve tool calls.
    userInterventionConfig: { approvalMode: 'headless' },
  };
  const sourceOperationId = process.env.LOBEHUB_OPERATION_ID;
  if (sourceOperationId) request.sourceOperationId = sourceOperationId;

  // Queue behind a running turn, start a turn when idle — never interrupt. The
  // start refuses (CONFLICT) if a turn began after the queue saw the topic idle;
  // then the message goes back to the queue. One entry id across attempts, so a
  // retried append is stored at most once.
  const entryId = randomUUID();
  const loop = topic.metadata?.harness === 'go-v1';
  let started: ExecAgentResult | undefined;
  for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS && !started; attempt += 1) {
    if (loop) {
      const current =
        attempt === 0 ? topic : await client.topic.getTopicDetail.query({ id: topicId });
      if (current?.agentId !== topic.agentId || current.metadata?.harness !== 'go-v1') {
        throw new Error(`Topic ${topicId} changed while sending. Refresh the conversation.`);
      }
      const active = current.metadata.runningOperation;
      const running = threadId
        ? await readLoopThread(topic.agentId, topicId, threadId, params.workspaceId)
        : active?.threadId
          ? undefined
          : active;
      if (running) {
        if (running.engine !== 'go-v1' || running.heteroType)
          throw new Error(`Wait for the current turn of ${topicId} to finish before sending.`);
        const queued = await queueLoopFollowUp(
          running.turnId ?? running.operationId,
          {
            commandId: entryId,
            generation: running.generation,
            kind: 'followUp',
            sourceOperationId,
            text: content,
          },
          params.workspaceId,
        );
        if (queued) return { agentId: topic.agentId, delivery: 'queued', threadId, topicId };
        continue;
      }
    } else {
      const queued = await client.agentSteerQueue.append.mutate({ id: entryId, request } as any);
      if (queued.queued) {
        return { agentId: topic.agentId, delivery: 'queued', threadId, topicId };
      }
      if (queued.reason !== 'idle') {
        throw new Error(
          queued.reason === 'full'
            ? `Topic ${topicId} already has too many messages waiting behind its running turn; try again after it finishes.`
            : `Could not queue the message behind the running turn of ${topicId}; try again.`,
        );
      }
    }
    try {
      started = await client.aiAgent.execAgent.mutate({
        ...request,
        ...(loop && { clientCapabilities: ['go-v1'], commandId: entryId }),
        supersedeLiveRun: false,
      } as any);
    } catch (error) {
      if ((error as { data?: { code?: string } })?.data?.code !== 'CONFLICT') throw error;
    }
  }
  if (!started) {
    throw new Error(`Topic ${topicId} kept starting new turns; try again in a moment.`);
  }
  if (!started.success) {
    throw new Error(`Failed to start the agent of ${topicId}: ${started.error || 'unknown error'}`);
  }

  return {
    agentId: topic.agentId,
    delivery: 'started',
    operationId: started.operationId,
    threadId,
    topicId,
  };
};

/** Phases from which the provider cannot bring a cloud device online. */
const UNWAKEABLE_PHASES: readonly ManagedDevicePhase[] = ['deleting', 'failed'];

/**
 * The device a new conversation runs on: an id from `lh device list`, or
 * `local` for the device this CLI is connected as. It has to be online — a run
 * is never moved to another machine behind the caller's back — unless it is a
 * sleeping cloud device, which the server wakes when it routes the run there,
 * holding the run until the device is online.
 *
 * @throws with a message fit for the user when the device cannot be used
 */
const resolveTargetDevice = async (
  client: TrpcClient,
  device: string,
  { allowOffline = false, agentId }: { allowOffline?: boolean; agentId?: string } = {},
): Promise<{ asleep: boolean; deviceId: string; online: boolean }> => {
  const deviceId = device === 'local' ? resolveLocalDeviceId() : device;
  if (!deviceId) {
    throw new Error(
      "No local device found. Run 'lh connect' first, then retry with --device local.",
    );
  }

  const devices = (await client.device.listDevices.query()) as {
    deviceId?: string;
    identitySource?: string | null;
    managedPhase?: ManagedDevicePhase;
    online?: boolean;
    registered?: boolean;
  }[];
  const matched = devices.find((candidate) => candidate.deviceId === deviceId);
  if (!matched) {
    throw new Error(`Device "${deviceId}" was not found. Check 'lh device list' and try again.`);
  }
  if (matched.online) return { asleep: false, deviceId, online: true };

  // A sleeping cloud device is not woken here: the server wakes it only once it
  // has routed the run to it, after refusing what it would not run there (an
  // agent fixed to another target), and with the run owner's own access.
  if (isManagedCloudDevice(matched)) {
    if (matched.managedPhase && UNWAKEABLE_PHASES.includes(matched.managedPhase)) {
      throw new Error(`Cloud device "${deviceId}" is ${matched.managedPhase} and cannot be woken.`);
    }
    return { asleep: true, deviceId, online: false };
  }
  // A worktree turn is queued by the server and waits for its device.
  if (allowOffline) return { asleep: false, deviceId, online: false };
  // The legacy gateway does not see a device connected only to Go. A
  // registered device is still checked for ownership and availability by
  // the selected gateway. Never reroute to a replacement device.
  if (matched.registered && agentId) {
    const config = await client.agent.getAgentConfigById.query({ agentId });
    if (config?.chatConfig?.newTopicHarness === 'go-v1')
      return { asleep: false, deviceId, online: false };
  }
  throw new Error(
    device === 'local'
      ? `Local device "${deviceId}" is not online. Reconnect with 'lh connect' and try again.`
      : `Device "${deviceId}" is not online. Bring it online and try again.`,
  );
};

/**
 * The working directory a new conversation starts in, checked before anything
 * is sent. It is a path on the device the conversation runs on, which may not
 * be this machine, so it is neither resolved against this shell's directory
 * nor checked for existence here — only for being absolute, POSIX or Windows.
 *
 * @throws with a message fit for the user when the path is not absolute
 */
export const parseNewConversationCwd = (cwd: string): string => {
  const trimmed = cwd.trim();
  if (!trimmed || !(path.posix.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed))) {
    throw new Error(
      `--cwd must be an absolute path on the device the conversation runs on (got "${cwd}").`,
    );
  }
  return trimmed;
};

/**
 * Whether the device knows `cwd` as a GitHub repository, from its recent
 * working directories (the composer's picker records the kind). A directory it
 * has not seen yet counts as a plain git repository; the kind only decides
 * whether pull requests are looked up for the topic's branch.
 */
const resolveWorktreeRepoType = async (
  client: TrpcClient,
  deviceId: string,
  cwd: string,
): Promise<'git' | 'github'> => {
  const devices = (await client.device.listDevices.query()) as {
    deviceId?: string;
    workingDirs?: { path?: string; repoType?: string }[];
  }[];
  const known = devices
    .find((candidate) => candidate.deviceId === deviceId)
    ?.workingDirs?.find((dir) => dir.path === cwd);
  return known?.repoType === 'github' ? 'github' : 'git';
};

/** Tries of a worktree submit whose answer never arrived. */
const WORKTREE_SUBMIT_ATTEMPTS = 3;
/** Backoff step between those tries. */
const WORKTREE_SUBMIT_RETRY_MS = 1000;

/**
 * Submit a worktree turn, retrying with the SAME ids when no answer arrives:
 * the server keys the submit by them, so a retry of one that committed
 * returns that conversation instead of opening a second one (and worktree).
 * An answer from the server (a refusal) is final.
 *
 * @throws with a message fit for the user, naming the topic to check when the
 * outcome stays unknown
 */
const submitWorktreeTurnOnce = async (
  client: TrpcClient,
  input: Record<string, any> & { topicId: string },
): Promise<{ topic?: { id?: string } }> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await client.aiAgent.submitWorktreeTurn.mutate(input as any)) as {
        topic?: { id?: string };
      };
    } catch (error) {
      if ((error as { data?: { code?: string } }).data?.code) throw error;
      if (attempt >= WORKTREE_SUBMIT_ATTEMPTS) {
        throw new Error(
          `No answer from the server for the new worktree conversation ${input.topicId} (${(error as Error).message}). It may have been opened: check 'lh topic view ${input.topicId}' before sending again.`,
          { cause: error },
        );
      }
      await sleep(WORKTREE_SUBMIT_RETRY_MS * attempt);
    }
  }
};

/**
 * Dispatch a message into a NEW conversation of an agent — the calling agent
 * itself by default — and start that agent on it: handing work to a fresh
 * conversation the way `sendToConversation` hands it to an existing one, with
 * the same authorship, reply route and relay bound. With a device the
 * conversation is bound to it, so its later turns run there too.
 *
 * @throws with a message fit for the user when the send is refused
 */
export const sendToNewConversation = async (
  client: TrpcClient,
  params: {
    agentId?: string;
    content: string;
    /** The working directory on the device; recorded on the new topic, so later turns keep it. */
    cwd?: string;
    /** Open a topic linked to no parent, even from inside a conversation. */
    detach?: boolean;
    device?: string;
    /** With `worktree`: the branch the new worktree starts from (default: the checkout's HEAD). */
    baseBranch?: string;
    /** Deployment-specific parameters (`--ext key=value`); see `parseExtension`. */
    ext?: Record<string, string>;
    /** The parent topic; overrides `LOBEHUB_TOPIC_ID`. */
    parentTopicId?: string;
    title?: string;
    /** Run in a new git worktree of `cwd`, created on `device` before the agent starts. */
    worktree?: boolean;
  },
): Promise<ConversationSendResult> => {
  const agentId = params.agentId ?? process.env.LOBEHUB_AGENT_ID;
  if (params.detach && params.parentTopicId) {
    throw new Error('Pass either --parent-topic-id or --detach, not both.');
  }
  // The parent: an explicit --parent-topic-id, else the conversation running
  // this command, else none; --detach links none.
  const parentTopicId = params.detach
    ? undefined
    : params.parentTopicId || process.env.LOBEHUB_TOPIC_ID || undefined;
  if (!agentId) {
    throw new Error(
      'No agent to start the new conversation with: pass --agent-id (LOBEHUB_AGENT_ID is not set).',
    );
  }
  const cwd = params.cwd === undefined ? undefined : parseNewConversationCwd(params.cwd);
  const baseBranch = params.baseBranch?.trim();
  if (params.baseBranch !== undefined && !params.worktree) {
    throw new Error('--base-branch only applies with --worktree.');
  }
  if (params.baseBranch !== undefined && !baseBranch) {
    throw new Error('--base-branch needs a branch name.');
  }
  if (params.worktree && (!cwd || !params.device)) {
    throw new Error(
      '--worktree needs --cwd, the repository checkout to branch from, and --device, the device that holds it.',
    );
  }

  const request: Record<string, any> = {
    agentId,
    prompt: params.content,
    trigger: 'cli',
    // Nobody is at the new conversation's composer to approve tool calls.
    userInterventionConfig: { approvalMode: 'headless' },
  };
  let deviceAsleep: string | undefined;
  let target: { asleep: boolean; deviceId: string; online: boolean } | undefined;
  if (params.device) {
    // A worktree turn is queued by the server and waits for its device, so an
    // offline one is accepted there; any other run needs the device now.
    target = await resolveTargetDevice(client, params.device, {
      agentId,
      allowOffline: params.worktree,
    });
    request.deviceId = target.deviceId;
    if (target.asleep) deviceAsleep = target.deviceId;
    // The server refuses (nothing written) when the agent's effective execution
    // target would drop the device, instead of running the work elsewhere.
    request.requireDevice = true;
  }
  if (params.title) request.title = params.title;
  if (params.ext && Object.keys(params.ext).length > 0) request.extensions = params.ext;
  // The topic is born with the directory, the same metadata the composer sends
  // for a folder picked before the first message; the server starts the run
  // there and keeps it for the topic's later turns.
  if (cwd) {
    request.appContext = {
      initialTopicMetadata: { workingDirectory: cwd, workingDirectoryConfig: { path: cwd } },
    };
  }
  // Recorded as the new topic's `metadata.openedBy`: it lists under its parent
  // (`lh topic list --parent-topic-id`).
  if (parentTopicId) request.openedByTopicId = parentTopicId;
  const sourceOperationId = process.env.LOBEHUB_OPERATION_ID;
  if (sourceOperationId) request.sourceOperationId = sourceOperationId;

  if (params.worktree && cwd) {
    // The worktree turn is its own request: the server creates the topic and
    // message under the ids minted here, then has the device add the worktree
    // (on a branch it names) and starts the agent in it — once the device is
    // online, if it is not yet. A fixed execution target on another device is
    // refused with nothing written, as `requireDevice` does for `execAgent`.
    const { appContext: _cwd, deviceId, requireDevice: _require, ...fields } = request;
    const repoType = await resolveWorktreeRepoType(client, deviceId, cwd);
    const input = {
      ...fields,
      assistantMessageId: generateEntityId('messages'),
      topicId: generateEntityId('topics'),
      userMessageId: generateEntityId('messages'),
      worktree: {
        ...(baseBranch && { baseBranch }),
        deviceId,
        path: cwd,
        repoType,
        sourcePath: cwd,
      },
    };
    const submitted = await submitWorktreeTurnOnce(client, input);
    const topicId = submitted.topic?.id;
    if (!topicId) throw new Error(`Failed to open a new worktree conversation of ${agentId}.`);

    return {
      agentId,
      delivery: 'created',
      topicId,
      worktree: {
        ...(baseBranch && { baseBranch }),
        repository: cwd,
        ...(target && !target.online && { waitingForDevice: true }),
      },
      // The worktree dispatch waits for a device but does not wake one.
      ...(deviceAsleep && { deviceAsleep }),
    };
  }

  const started = (await startCliTurn(client, request)) as {
    error?: string;
    operationId?: string;
    success?: boolean;
    topicId?: string;
  };
  if (!started.success || !started.topicId) {
    throw new Error(
      `Failed to start a new conversation of ${agentId}: ${started.error || 'unknown error'}`,
    );
  }

  return {
    agentId,
    delivery: 'created',
    ...(deviceAsleep && { deviceAsleep }),
    operationId: started.operationId,
    topicId: started.topicId,
  };
};

/**
 * Collect one `--ext key=value` into the map of a new conversation's
 * deployment-specific parameters. The value is everything after the first
 * `=`, so it may contain `=` itself; a repeated key keeps the last value.
 */
export const parseExtension = (
  value: string,
  previous: Record<string, string> = {},
): Record<string, string> => {
  const separator = value.indexOf('=');
  const key = separator === -1 ? '' : value.slice(0, separator).trim();
  if (!key) throw new InvalidArgumentError('Expected key=value, e.g. runAccount=<id>.');
  return { ...previous, [key]: value.slice(separator + 1) };
};

/** Options shared by the commands that send into a new conversation. */
export interface NewConversationOptions {
  agentId?: string;
  baseBranch?: string;
  cwd?: string;
  device?: string;
  ext?: Record<string, string>;
  title?: string;
  worktree?: boolean;
}

export const NEW_CONVERSATION_OPTIONS_HELP = {
  agentId:
    'Agent of the new conversation (default: the agent running this command, LOBEHUB_AGENT_ID)',
  baseBranch:
    "With --worktree: the branch the new worktree starts from (default: the checkout's current HEAD)",
  cwd: 'Working directory of the new conversation — an absolute path on the device it runs on, e.g. a repo checkout; later turns keep it',
  worktree:
    'Run the new conversation in a new git worktree of --cwd (on its own branch), created on --device before the agent starts',
  device:
    'Device the new conversation runs on — an id from `lh device list`, or "local" for this machine; later turns stay on it. A sleeping cloud device is woken',
  ext: 'Deployment-specific parameter for the new conversation, e.g. --ext runAccount=<id> on LobeHub Cloud; ignored by deployments that do not define it. Repeatable',
  title: 'Title of the new conversation (default: taken from the message)',
};

/** Print a send's outcome, or the reason it was refused, and set the exit code. */
export const reportConversationSend = async (
  send: () => Promise<ConversationSendResult>,
  options: { json?: boolean },
) => {
  let result: ConversationSendResult;
  try {
    result = await send();
  } catch (error) {
    log.error((error as Error).message);
    process.exit(1);
    return;
  }

  if (options.json) {
    outputJson(result);
    return;
  }

  if (result.worktree) {
    const from = result.worktree.baseBranch ? ` from ${pc.bold(result.worktree.baseBranch)}` : '';
    console.log(
      `${pc.green('✓')} Opened ${pc.bold(result.topicId)}. The device creates a new git worktree of ${result.worktree.repository}${from} on its own branch; the agent starts in it once that is done.`,
    );
    if (result.deviceAsleep) {
      console.log(
        pc.dim(
          `Cloud device ${result.deviceAsleep} is asleep: this waits until it is woken ('lh device wake ${result.deviceAsleep}').`,
        ),
      );
    } else if (result.worktree.waitingForDevice) {
      console.log(pc.dim('The device is offline: this waits until it comes back online.'));
    }
    console.log(
      pc.dim(
        'The answer arrives in that conversation. If it replies to you, the reply wakes this one.',
      ),
    );
    return;
  }

  console.log(
    result.delivery === 'created'
      ? `${pc.green('✓')} Opened ${pc.bold(result.topicId)}; its agent is working on it (operation ${pc.dim(result.operationId ?? 'n/a')}).`
      : result.delivery === 'started'
        ? `${pc.green('✓')} Sent to ${pc.bold(result.topicId)}; its agent is working on it (operation ${pc.dim(result.operationId ?? 'n/a')}).`
        : `${pc.green('✓')} Sent to ${pc.bold(result.topicId)}; it is busy, so its agent takes the message right after the current turn.`,
  );
  if (result.deviceAsleep) {
    console.log(
      pc.dim(
        `Cloud device ${result.deviceAsleep} is asleep; it is woken when the run is routed to it, and the agent begins once it is online.`,
      ),
    );
  }
  console.log(
    pc.dim(
      'The answer arrives in that conversation. If it replies to you, the reply wakes this one.',
    ),
  );
};

export function registerTopicSendCommand(topic: Command) {
  topic
    .command('send [topicId]')
    .description(
      "Send a message to another conversation and have its agent act on it (queued if it is busy), or with --new hand it to a new conversation. Unlike 'lh message create', this wakes the agent",
    )
    .requiredOption('-c, --content <content>', 'Message content')
    .option('--new', 'Open a new conversation for the message instead of sending to <topicId>')
    .option('--agent-id <id>', `With --new: ${NEW_CONVERSATION_OPTIONS_HELP.agentId}`)
    .option('--device <target>', `With --new: ${NEW_CONVERSATION_OPTIONS_HELP.device}`)
    .option('--cwd <path>', `With --new: ${NEW_CONVERSATION_OPTIONS_HELP.cwd}`)
    .option('--worktree', `With --new: ${NEW_CONVERSATION_OPTIONS_HELP.worktree}`)
    .option('--base-branch <branch>', NEW_CONVERSATION_OPTIONS_HELP.baseBranch)
    .option('--title <title>', `With --new: ${NEW_CONVERSATION_OPTIONS_HELP.title}`)
    .option('--ext <key=value>', `With --new: ${NEW_CONVERSATION_OPTIONS_HELP.ext}`, parseExtension)
    .option(
      '--parent-topic-id <tpc_id>',
      'With --new: the parent topic the new one lists under (default: the conversation running this command, LOBEHUB_TOPIC_ID)',
    )
    .option(
      '--detach',
      'With --new: link the new topic to no parent, even from inside a conversation',
    )
    .option(
      '--workspace <id|slug>',
      "The workspace the topic lives in (overrides LOBEHUB_WORKSPACE_ID and 'workspace use')",
    )
    .option('--json', 'Output JSON')
    .addHelpText(
      'after',
      `
Examples:
  lh topic send tpc_xxx -c "Iterate the verifier with these notes"
  lh topic send --new -c "Draft the release notes" --device local --title "Release notes"
  lh topic send --new -c "Fix the failing test" --device local --cwd /Users/me/code/app
  lh topic send --new -c "Try the new parser" --device local --cwd /Users/me/code/app --worktree --base-branch main
  lh topic send --new -c "Check the flaky test" --parent-topic-id tpc_xxx
  lh topic send --new -c "Fix the build" --device "<cloud-device-id>" --ext "runAccount=<plan-id>"

Run from inside a conversation, --new opens a topic linked to it as its parent
('lh topic list --parent-topic-id <id>' lists them); --detach opens one that
stands on its own.

Run by an agent, the message is shown as written by that agent, and the
receiving agent can answer it with 'lh message reply <messageId>', which wakes
the sending conversation. Agents that keep sending to each other are stopped
after a few rounds, so a person can step in.`,
    )
    .action(
      async (
        topicId: string | undefined,
        options: NewConversationOptions & {
          content: string;
          detach?: boolean;
          json?: boolean;
          new?: boolean;
          parentTopicId?: string;
          workspace?: string;
        },
      ) => {
        const workspaceId = await resolveWorkspaceRef(options.workspace);
        const client = await getTrpcClient(workspaceId);
        await reportConversationSend(() => {
          if (options.new) {
            if (topicId) throw new Error('Pass either <topicId> or --new, not both.');
            return sendToNewConversation(client, { ...options });
          }
          if (!topicId) {
            throw new Error('Pass the <topicId> to send to, or --new to open a new conversation.');
          }
          if (
            options.agentId ||
            options.baseBranch !== undefined ||
            options.cwd !== undefined ||
            options.device ||
            options.title ||
            options.ext ||
            options.parentTopicId ||
            options.detach ||
            options.worktree
          ) {
            throw new Error(
              '--agent-id, --device, --cwd, --worktree, --base-branch, --title, --ext, --parent-topic-id and --detach only apply with --new; an existing conversation keeps its own.',
            );
          }
          return sendToConversation(client, { content: options.content, workspaceId, topicId });
        }, options);
      },
    );
}
