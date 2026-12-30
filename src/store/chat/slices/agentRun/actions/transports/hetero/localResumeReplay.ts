import type { HeteroSessionImportMessage, UIChatMessage } from '@lobechat/types';

import { messageService } from '@/services/message';
import { hydrateProjectedToolMessages } from '@/services/message/hydrateProjectedTools';

import { buildResumeReplayMessages, shouldHydrateResumeReplay } from './resumeReplay';

/**
 * The prior turns a resumed local run hands main, so it can rebuild a Claude
 * Code transcript the CLI already garbage-collected (default 30 days) —
 * without it, `--resume <staleId>` dies with "No conversation found with
 * session ID".
 *
 * Tool bodies the read path projected away are restored first: this
 * transcript is written to disk and resumed from, so an emptied tool result
 * would persist as "this tool returned nothing" for every later turn.
 *
 * Only for Claude Code. Main consumes `resumeReplayMessages` in exactly one
 * place (`HeterogeneousAgentImpl`'s `ensureClaudeCodeResumeTranscript`),
 * which is gated on `agentType === 'claude-code'` and no-ops when the
 * transcript is still on disk. Restoring for the other adapters would spend
 * one authenticated round trip per historical tool, every turn, on a
 * payload nothing reads.
 */
export const buildLocalResumeReplay = async (
  agentType: string,
  replaySource: UIChatMessage[] | undefined,
  message: string,
): Promise<HeteroSessionImportMessage[]> =>
  buildResumeReplayMessages(
    shouldHydrateResumeReplay(agentType)
      ? // A degraded transcript still resumes; a thrown error would lose
        // the prompt, so `missing` is deliberately not acted on here.
        (await hydrateProjectedToolMessages(replaySource, messageService.getToolResultPayloads))
          .messages
      : replaySource,
    message,
  );
