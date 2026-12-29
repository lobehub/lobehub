import { createReadStream, existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as nextTick } from 'node:timers/promises';

import {
  buildClaudeCodeImportPayload,
  buildCodexImportPayload,
  CLAUDE_CODE_ENTRYPOINT,
  parseClaudeCodeSession,
  readTranscriptHead,
  slimTranscriptRecord,
  type TranscriptHead,
} from '@lobechat/heterogeneous-agents/transcript';
import type { HeteroSessionImportPayload, HeteroSessionImportSource } from '@lobechat/types';

import { createLogger } from '@/utils/logger';

import { subagentsDirOf } from './files';

const logger = createLogger('modules:heteroSession');

/** Parsing runs on the main process: hand it back after this much text. */
const YIELD_EVERY_CHARS = 1024 * 1024;

/** Lines split on "\n" only: `readline` also breaks at U+2028, which JSON leaves unescaped. */
async function* readLines(filePath: string): AsyncGenerator<string> {
  // One line can be many chunks long, so its parts are joined once.
  let parts: string[] = [];
  for await (const chunk of createReadStream(filePath, {
    encoding: 'utf8',
    highWaterMark: 256 * 1024,
  }) as AsyncIterable<string>) {
    const [rest, ...lines] = chunk.split('\n');
    parts.push(rest);
    for (const line of lines) {
      yield parts.join('');
      parts = [line];
    }
  }
  yield parts.join('');
}

/** Records line by line, so a transcript is never in memory as a whole. */
async function* readRecords(filePath: string): AsyncGenerator<any> {
  let chars = 0;
  for await (const line of readLines(filePath)) {
    if (!line) continue;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      continue; // still being written, or corrupt
    }
    yield record;
    chars += line.length;
    if (chars > YIELD_EVERY_CHARS) {
      chars = 0;
      await nextTick();
    }
  }
}

/** Reads until the session says where it was started and by what; usually a few lines. */
export const readSessionHead = async (
  source: HeteroSessionImportSource,
  filePath: string,
): Promise<TranscriptHead | undefined> => {
  for await (const record of readRecords(filePath)) {
    const head = readTranscriptHead(source, record);
    if (head) return head;
  }
};

const readSlimRecords = async (source: HeteroSessionImportSource, filePath: string) => {
  const records: any[] = [];
  for await (const record of readRecords(filePath)) {
    const slim = slimTranscriptRecord(source, record);
    if (slim) records.push(slim);
  }
  return records;
};

/** Newest write time of a session's subagent transcripts, 0 without any. */
export const subagentsMtime = async (filePath: string): Promise<number> => {
  const dir = subagentsDirOf(filePath);
  if (!existsSync(dir)) return 0;
  const times = await Promise.all(
    (await readdir(dir))
      .filter((file) => file.endsWith('.jsonl'))
      .map(async (file) => (await stat(path.join(dir, file)).catch(() => undefined))?.mtimeMs ?? 0),
  );
  return Math.max(0, ...times);
};

/**
 * Parse one transcript into the normalized import payload. For Claude Code,
 * subagent transcripts under `<sessionId>/subagents/` are attached as threads.
 */
export const readSession = async (
  source: HeteroSessionImportSource,
  filePath: string,
): Promise<{
  payload: HeteroSessionImportPayload | null;
  /** a LobeHub run wrote to it, so the conversation went on there */
  resumedInLobeHub: boolean;
}> => {
  const records = await readSlimRecords(source, filePath);
  if (source === 'codex')
    return { payload: buildCodexImportPayload(records), resumedInLobeHub: false };

  const resumedInLobeHub = records.some((r) => r.entrypoint === CLAUDE_CODE_ENTRYPOINT);
  const payload = buildClaudeCodeImportPayload(records);
  const subagentsDir = subagentsDirOf(filePath);
  if (!payload || !existsSync(subagentsDir)) return { payload, resumedInLobeHub };

  const threads: NonNullable<HeteroSessionImportPayload['threads']> = [];
  for (const file of await readdir(subagentsDir)) {
    if (!file.endsWith('.jsonl')) continue;
    try {
      const parsed = parseClaudeCodeSession(
        await readSlimRecords(source, path.join(subagentsDir, file)),
        { sessionIdOverride: payload.sessionId, sidechain: true },
      );
      if (!parsed) continue;
      threads.push({
        // agent file names (`agent-<hex>`) are globally unique — no session scoping needed
        clientId: `claude-code-thread-${path.basename(file, '.jsonl')}`,
        messages: parsed.messages,
        title: parsed.title,
        type: 'standalone',
      });
    } catch (error) {
      logger.warn(`failed to parse subagent transcript ${file}: ${(error as Error).message}`);
    }
  }
  if (threads.length > 0) payload.threads = threads;
  return { payload, resumedInLobeHub };
};
