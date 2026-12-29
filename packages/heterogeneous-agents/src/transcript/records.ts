import type { HeteroSessionImportSource } from '@lobechat/types';

import { CLAUDE_CODE_ENTRYPOINT } from '../adapters/claudeCode/entrypoint';

const withoutImageData = (block: any): any => {
  if (block?.type === 'image') return { type: 'image' };
  if (block?.type === 'input_image') return { type: 'input_image' };
  if (block?.type === 'tool_result' && Array.isArray(block.content))
    return { ...block, content: block.content.map(withoutImageData) };
  return block;
};

const CODEX_RECORDS = new Set(['response_item', 'session_meta', 'turn_context']);

/**
 * Drop what the parsers never read, right after a line was parsed. Embedded images and
 * the second copy of every tool result make up most of a long transcript, and
 * some reach hundreds of megabytes. Undefined means the whole record can go.
 */
export const slimTranscriptRecord = (source: HeteroSessionImportSource, record: any): any => {
  if (source === 'codex') {
    if (record?.type === 'event_msg')
      return record.payload?.type === 'token_count' ? record : undefined;
    if (!CODEX_RECORDS.has(record?.type)) return undefined;
    const { payload } = record;
    if (record.type !== 'response_item' || !payload) return record;
    const { encrypted_content: _, ...rest } = payload;
    return {
      ...record,
      payload: Array.isArray(rest.content)
        ? { ...rest, content: rest.content.map(withoutImageData) }
        : rest,
    };
  }

  if (record?.type === 'user' || record?.type === 'assistant') {
    const { toolUseResult: _, ...rest } = record;
    if (!Array.isArray(rest.message?.content)) return rest;
    return {
      ...rest,
      message: { ...rest.message, content: rest.message.content.map(withoutImageData) },
    };
  }

  // Meta records only link the conversation together and carry a few fields of it.
  const { aiTitle, cwd, entrypoint, isSidechain, leafUuid, parentUuid, sessionId, type, uuid } =
    record ?? {};
  return type
    ? { aiTitle, cwd, entrypoint, isSidechain, leafUuid, parentUuid, sessionId, type, uuid }
    : undefined;
};

/** What the first records of a transcript say about the session. */
export interface TranscriptHead {
  /** the program that started it: `cli`, `lobehub`, `codex_exec`, … */
  origin?: string;
  sessionId: string;
  startAt?: string;
  /** a Codex rollout written by a subagent of another session */
  subagent?: boolean;
  workingDirectory: string;
}

/** The head, once `record` is the one that has it. */
export const readTranscriptHead = (
  source: HeteroSessionImportSource,
  record: any,
): TranscriptHead | undefined => {
  if (source === 'codex') {
    const meta = record?.type === 'session_meta' ? record.payload : undefined;
    if (!meta?.id || !meta.cwd) return undefined;
    return {
      origin: meta.source === 'exec' ? 'codex_exec' : meta.originator,
      sessionId: meta.id,
      startAt: meta.timestamp ?? record.timestamp,
      subagent: Boolean(meta.source?.subagent),
      workingDirectory: meta.cwd,
    };
  }

  if (!record?.sessionId || !record.cwd) return undefined;
  return {
    origin: record.entrypoint,
    sessionId: record.sessionId,
    startAt: record.timestamp,
    workingDirectory: record.cwd,
  };
};

/**
 * Whether a program ran this session instead of a person. LobeHub's own runs write to
 * the same folders, and they already are topics; scripts (`claude -p`, `codex exec`)
 * leave one-shot sessions nobody wants to go on with.
 */
export const isProgrammaticSession = ({
  origin,
  subagent,
}: Pick<TranscriptHead, 'origin' | 'subagent'>): boolean =>
  Boolean(subagent) ||
  (!!origin &&
    (origin === CLAUDE_CODE_ENTRYPOINT ||
      origin.startsWith('lobehub') ||
      origin.startsWith('sdk-') ||
      origin === 'codex_exec'));
