import { RequestTrigger, type UserInterventionConfig } from '@lobechat/types';

import type { InternalExecAgentParams } from '../aiAgent/types';
import { interventionFor } from './intervention';
import type { PlanTurn } from './plan';
import { canonical } from './sources';
import { sha256 } from './state';

export const defaultMaxRuns = 500;
export const defaultTimeLimitMs = 24 * 60 * 60 * 1000;

type Request = InternalExecAgentParams;
type Source = Pick<
  PlanTurn,
  'assistantMessageId' | 'model' | 'priorHeadId' | 'provider' | 'topicId' | 'userMessageId'
>;

type Profile = Pick<
  Request,
  | 'disableLocalSystem'
  | 'disableTools'
  | 'userInterventionConfig'
  | 'interactiveStart'
  | 'acceptsArtboardWorks'
  | 'acceptsFileWorks'
  | 'acceptsImageToolErrorCard'
  | 'clientProtocol'
>;

function proof(source: string, settings: Profile) {
  const { approvalMode, allowList, unattended } = interventionFor(settings);
  return sha256(
    canonical([
      'launch.v1',
      source,
      !!settings.disableTools,
      !!settings.disableLocalSystem,
      !!settings.interactiveStart,
      approvalMode,
      allowList ?? [],
      !!unattended,
      settings.clientProtocol,
      !!settings.acceptsArtboardWorks,
      !!settings.acceptsFileWorks,
      !!settings.acceptsImageToolErrorCard,
    ]),
  );
}

function sourceKey(request: Request, turn: Source, content: string) {
  const ids = (keys?: string[]) => [...new Set(keys ?? [])];
  return sha256(
    canonical([
      turn.topicId,
      turn.userMessageId,
      turn.assistantMessageId,
      turn.priorHeadId,
      turn.provider,
      turn.model,
      content,
      ids(request.fileIds).sort(),
      ids(request.selectedSkillIds),
      ids(request.selectedToolIds),
      request.trigger,
      request.appContext?.threadId,
      request.appContext?.groupId,
    ]),
  );
}

// Only the checksum of the initial source is durable. A request that needs
// ephemeral credentials, instructions, callbacks or custom limits cannot be
// reconstructed from the stored user message and the pinned model alone.
export function launchSourceDigest(request: Request, turn: Source, selectedContent?: string) {
  const { appContext: app } = request;
  if (
    !turn.userMessageId ||
    (request.trigger !== RequestTrigger.Chat && request.trigger !== RequestTrigger.Cli) ||
    request.onOperationCreated ||
    request.shareGate ||
    request.loopSource ||
    request.resume ||
    request.suppressUserMessage ||
    request.parentOperationId ||
    request.reservedOperationId ||
    request.functionTools?.length ||
    request.agentConfigSnapshot ||
    request.additionalContexts?.length ||
    request.instructions ||
    request.additionalPluginIds?.length ||
    request.exclusivePluginIds ||
    request.deviceId ||
    request.localDeviceId ||
    request.requireDevice ||
    request.llmExecutor ||
    request.botContext ||
    request.botPlatformContext ||
    request.discordContext ||
    request.agentSender ||
    request.files?.length ||
    request.mentionedAgents?.length ||
    app?.agentSignal ||
    app?.isSubAgent ||
    app?.editingAgentId ||
    app?.editingGroupId ||
    (request.maxSteps ?? defaultMaxRuns) !== defaultMaxRuns ||
    (request.timeLimitMs ?? defaultTimeLimitMs) !== defaultTimeLimitMs
  )
    return;
  return proof(sourceKey(request, turn, selectedContent ?? request.prompt), request);
}

const flags = [
  'interactiveStart',
  'disableTools',
  'disableLocalSystem',
  'acceptsArtboardWorks',
  'acceptsFileWorks',
  'acceptsImageToolErrorCard',
] as const;
const approvals: UserInterventionConfig['approvalMode'][] = [
  'manual',
  'headless',
  'auto-run',
  'allow-list',
];

// Match only standard first-party request profiles. Every candidate must
// reproduce the original digest. Never infer permission from a new default
// or fall back to a looser profile when the original is unavailable.
export function matchLaunchSource(
  digest: string,
  request: Request,
  turn: Source,
): Request | undefined {
  const key = sourceKey(request, turn, request.prompt);
  for (const clientProtocol of [undefined, 2, 1] as const) {
    // Reuse the first-party feature declarations without persisting a copy
    // of the client's request. Each flag is independent.
    for (let i = 0; i < 2 ** flags.length; i++) {
      const settings: Profile = { clientProtocol };
      flags.forEach((field, bit) => {
        settings[field] = !!(i & (1 << bit));
      });
      for (const approvalMode of approvals) {
        const profile = { ...settings, userInterventionConfig: { approvalMode } };
        if (proof(key, profile) === digest) return { ...request, ...profile };
      }
    }
  }
}
