import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { VerifyToolIdentifier } from '@lobechat/builtin-tool-verify';
import { buildVerifierPrompt } from '@lobechat/prompts';
import { RequestTrigger } from '@lobechat/types';
import debug from 'debug';

import { AgentModel } from '@/database/models/agent';
import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import type { LobeChatDatabase } from '@/database/type';
import type { AgentHook, AgentHookEvent } from '@/server/services/agentRuntime/hooks/types';
import { AiAgentService } from '@/server/services/aiAgent';

import type { VerifierAgentRunner } from './executor';
import { settleVerifierCheckFromTerminal } from './verifierTerminal';

const log = debug('lobe-server:verify-agent-verifier');

/**
 * Per-file and combined byte ceiling for directly attaching evidence artifacts
 * to a multimodal verifier run. Inline/OpenRouter Gemini requests reject larger
 * payloads (e.g. long screen recordings) with HTTP 400 "The provided file exceeds
 * the maximum supported size limit", so oversized files are skipped from direct
 * attachment and noted with their metadata in the verifier prompt instead.
 */
export const MAX_VERIFIER_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_VERIFIER_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const formatSizeMiB = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;

/**
 * Build the instruction for a verifier sub-agent investigating one check. The
 * sub-agent reports its verdict by calling the `submitVerifyResult` tool with the
 * `checkItemId` injected here — it does not write to the DB directly.
 *
 * `evidence` is what the builder self-captured during the run: the
 * verifier judges against the run goal AND this evidence — it's the verifier's
 * primary Data, not a competing verdict.
 */
/**
 * Build a {@link VerifierAgentRunner} that runs each `agent`-type check as a
 * **verify agent**: it opens an isolated thread and `execAgent`s (headless) with
 * the check context (incl. `checkItemId`) injected into the prompt. The verify
 * agent investigates and writes its verdict back via the `submitVerifyResult`
 * tool during its run — no document creation, no output parsing, no external
 * completion hook.
 *
 * Which agent runs is selectable: when the task pins a `verifierAgentId`
 * (`TaskVerifyConfig.verifierAgentId`) that agent runs under its OWN agency
 * config (executionTarget / device / provider) — so picking a heterogeneous
 * agent (e.g. Codex) naturally gives the verifier device + browser access. When
 * unset (or the pinned agent no longer exists) it falls back to the builtin
 * verify agent, which receives a verify-safe provider/model resolved by the
 * lifecycle layer. That resolver intentionally filters heterogeneous runtime
 * identifiers (e.g. claude-code / codex) that cannot run LobeHub LLM calls.
 */
export const createVerifierAgentRunner = (params: {
  db: LobeChatDatabase;
  deliverable: string;
  /** Verify-safe model selected by the completion lifecycle. */
  model?: string | null;
  provider?: string | null;
  /** Parent task scope so the verifier can inspect the task and its pinned documents. */
  taskId?: string | null;
  topicId?: string | null;
  userId: string;
  /** Task-pinned verify agent. Falls back to the builtin verify agent when unset/missing. */
  verifierAgentId?: string | null;
  workspaceId?: string;
}): VerifierAgentRunner | undefined => {
  const {
    db,
    deliverable,
    model,
    provider,
    taskId,
    topicId,
    userId,
    verifierAgentId,
    workspaceId,
  } = params;
  if (!topicId) return undefined;

  return async ({ checkItem, evidence, goal, operationId }) => {
    // The detailed instruction is the criterion's rule body, stored in a document.
    const instruction =
      checkItem.definition || checkItem.resourceSnapshot
        ? JSON.stringify({
            definition: checkItem.definition,
            resources: checkItem.resourceSnapshot,
          })
        : checkItem.documentId
          ? ((await new DocumentModel(db, userId, workspaceId).findById(checkItem.documentId))
              ?.content ?? undefined)
          : undefined;

    const agentModel = new AgentModel(db, userId, workspaceId);

    // Resolve which agent verifies. A pinned agent runs as itself (`agentId`) so
    // its own agency config drives execution target/provider — we don't override
    // its model/provider. The builtin fallback runs by `slug` with the verify-safe
    // model/provider selected by lifecycle.
    let agentRef: { agentId: string } | { slug: string };
    let useProvidedModelConfig = false;
    // A pinned agent (selected for its runtime/device) carries only its own
    // configured plugins, so it lacks the verify writeback tool — inject it, else
    // the verdict never lands and the check result is stuck `running`. The builtin
    // verify agent already declares this tool in its plugins, so it isn't re-added.
    let extraPluginIds: string[] = [];

    if (verifierAgentId && (await agentModel.existsById(verifierAgentId))) {
      agentRef = { agentId: verifierAgentId };
      extraPluginIds = [VerifyToolIdentifier];
    } else {
      if (verifierAgentId) {
        log('pinned verify agent %s not found, falling back to builtin', verifierAgentId);
      }
      // Materialize the builtin verify agent (idempotent) to get an id for the thread.
      const builtin = await agentModel.getBuiltinAgent(BUILTIN_AGENT_SLUGS.verifyAgent);
      if (!builtin) {
        log('verify agent unavailable, cannot run agent verifier for check %s', checkItem.id);
        return null;
      }
      agentRef = { slug: BUILTIN_AGENT_SLUGS.verifyAgent };
      useProvidedModelConfig = true;
    }

    // Attach the builder-captured file artifacts (screenshots / videos / large
    // text) so a multimodal verifier can SEE them — the prompt only references
    // them by presence + caption, which is blind for visual checks. Pre-check
    // file sizes so oversized videos/files do not deterministically fail with
    // upstream 400 file-size-limit errors.
    const candidateFileIds = Array.from(
      new Set((evidence ?? []).map((e) => e.fileId).filter((id): id is string => Boolean(id))),
    );
    const filesById = new Map<
      string,
      { fileType?: string | null; id: string; name?: string | null; size?: number | null }
    >();
    if (candidateFileIds.length > 0) {
      const fileRows = await new FileModel(db, userId, workspaceId).findByIds(candidateFileIds);
      for (const file of fileRows) {
        filesById.set(file.id, file);
      }
    }

    const evidenceFileIds: string[] = [];
    const admittedFileIds = new Set<string>();
    let attachedBytes = 0;
    const promptEvidence = evidence?.map((item) => {
      if (!item.fileId) return item;
      if (admittedFileIds.has(item.fileId)) return item;

      const file = filesById.get(item.fileId);
      const size = typeof file?.size === 'number' && file.size > 0 ? file.size : undefined;
      const exceedsSingleLimit = size !== undefined && size > MAX_VERIFIER_ATTACHMENT_BYTES;
      const exceedsTotalLimit =
        size !== undefined &&
        !exceedsSingleLimit &&
        attachedBytes + size > MAX_VERIFIER_TOTAL_ATTACHMENT_BYTES;

      if (exceedsSingleLimit || exceedsTotalLimit) {
        const limitBytes = exceedsSingleLimit
          ? MAX_VERIFIER_ATTACHMENT_BYTES
          : MAX_VERIFIER_TOTAL_ATTACHMENT_BYTES;
        const reason = exceedsSingleLimit
          ? `exceeds per-file model attachment limit (${formatSizeMiB(size)} > ${formatSizeMiB(limitBytes)})`
          : `exceeds combined model attachment budget (${formatSizeMiB(attachedBytes + size)} > ${formatSizeMiB(limitBytes)})`;
        const metaParts = [
          file?.name ? `name="${file.name}"` : undefined,
          file?.fileType ? `type="${file.fileType}"` : undefined,
          `size=${formatSizeMiB(size)}`,
          `fileId="${item.fileId}"`,
        ].filter(Boolean);
        const skipNote = `[direct attachment skipped: ${reason}; ${metaParts.join(', ')}]`;
        log(
          'skipping oversized evidence attachment %s for check %s (%s)',
          item.fileId,
          checkItem.id,
          reason,
        );
        return {
          ...item,
          content: item.content ? `${item.content}\n${skipNote}` : skipNote,
        };
      }

      admittedFileIds.add(item.fileId);
      evidenceFileIds.push(item.fileId);
      if (size !== undefined) attachedBytes += size;
      return item;
    });

    const terminalHookBody = {
      checkItemId: checkItem.id,
      parentOperationId: operationId,
      userId,
      ...(workspaceId ? { workspaceId } : {}),
    };
    const hooks: AgentHook[] = [
      {
        handler: async (event: AgentHookEvent) => {
          await settleVerifierCheckFromTerminal(
            db,
            userId,
            {
              checkItemId: checkItem.id,
              errorMessage: event.errorMessage,
              errorType: event.errorType,
              parentOperationId: operationId,
              reason: event.reason,
              verifierOperationId: event.operationId,
            },
            workspaceId,
          );
        },
        id: 'verify-agent-terminal',
        type: 'onComplete' as const,
        webhook: {
          body: terminalHookBody,
          delivery: 'qstash' as const,
          url: '/api/workflows/verify/on-verifier-complete',
        },
      },
    ];
    const verifierPrompt = buildVerifierPrompt({
      checkItem,
      deliverable,
      evidence: promptEvidence,
      goal,
      instruction,
    });

    // The aiAgent → agentRuntime completion → verify lifecycle → this runner →
    // aiAgent import cycle is safe statically: every use here is call-time (inside
    // this runner), so the module is fully initialized before it runs.
    const result = await new AiAgentService(db, userId, { workspaceId }).execAgent({
      // Inject the verify writeback tool for pinned agents (no-op list otherwise).
      ...(extraPluginIds.length ? { additionalPluginIds: extraPluginIds } : {}),
      // A fresh topic keeps the verifier isolated without inheriting the
      // parent topic's thread message processors. Those processors can filter
      // the verifier user turn during queued resume and leave only system
      // messages for the first LLM call.
      appContext: { taskId },
      autoStart: true,
      ...(evidenceFileIds.length ? { fileIds: evidenceFileIds } : {}),
      hooks,
      // Only the builtin fallback receives lifecycle's verify-safe model/provider;
      // a pinned agent keeps its own runtime config.
      ...(useProvidedModelConfig && model ? { model } : {}),
      parentOperationId: operationId,
      prompt: verifierPrompt,
      ...(useProvidedModelConfig && provider ? { provider } : {}),
      ...agentRef,
      // Every LobeHub-routed model call must name its trigger, so spend logs
      // attribute the verifier run to acceptance.
      trigger: RequestTrigger.Verify,
      userInterventionConfig: { approvalMode: 'headless' },
    });

    return { verifierOperationId: result.operationId };
  };
};
