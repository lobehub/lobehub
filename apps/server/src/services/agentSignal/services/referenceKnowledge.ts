import debug from 'debug';

import type { LobeChatDatabase } from '@/database/type';
import { AgentDocumentsService } from '@/server/services/agentDocuments';

const log = debug('lobe-server:agent-signal:reference-knowledge');

/**
 * The agent document that holds business reference data learned from conversations: prices,
 * sizes, codes, contacts. Indexed, not always injected (the default progressive load): the agent
 * sees it is there and reads it when a task needs a number, so a growing table does not ride in
 * every request.
 */
export const REFERENCE_KNOWLEDGE_FILENAME = 'reference.md';
const REFERENCE_KNOWLEDGE_HEADING = '# 参考资料';
const REFERENCE_KNOWLEDGE_INTRO =
  '从对话里自动整理的业务参考数据（价格、尺寸、编码、名单、日期等）。可以直接修改或删除条目，新内容会追加在最上面。';

/** Oldest entries fall off past this, so an always-growing table stays a readable document. */
export const MAX_REFERENCE_ENTRIES = 80;
const MAX_ENTRY_CHARS = 300;

export interface ReferenceKnowledgeEntry {
  /** Local date the entry was learned, `YYYY-MM-DD`. */
  date: string;
  text: string;
}

/** Whitespace, punctuation width and case differ freely between two sightings of one fact. */
const comparable = (text: string) =>
  text.replaceAll(/[\s，。；、,.;:：“”"'‘’「」]/g, '').toLowerCase();

const ENTRY_LINE = /^- (.*?)(?:（(\d{4}-\d{2}-\d{2})）)?$/;

/** The entries already in the document, newest first, as {@link renderReferenceKnowledge} wrote them. */
export const parseReferenceKnowledge = (content: string | null | undefined) =>
  (content ?? '')
    .split('\n')
    .map((line) => ENTRY_LINE.exec(line.trim()))
    .filter((match): match is RegExpExecArray => Boolean(match?.[1]?.trim()))
    .map((match) => ({ date: match[2] ?? '', text: match[1].trim() }));

export const renderReferenceKnowledge = (entries: ReferenceKnowledgeEntry[]) =>
  [
    REFERENCE_KNOWLEDGE_HEADING,
    '',
    REFERENCE_KNOWLEDGE_INTRO,
    '',
    ...entries.map((entry) => `- ${entry.text}${entry.date ? `（${entry.date}）` : ''}`),
    '',
  ].join('\n');

/**
 * Prepends new entries to the existing ones: a fact already listed (compared loosely) is not
 * listed twice, and the list is cut to {@link MAX_REFERENCE_ENTRIES}, oldest out first.
 */
export const mergeReferenceKnowledge = (
  existing: ReferenceKnowledgeEntry[],
  incoming: ReferenceKnowledgeEntry[],
) => {
  const seen = new Set(existing.map((entry) => comparable(entry.text)));
  const fresh: ReferenceKnowledgeEntry[] = [];
  for (const entry of incoming) {
    const text = entry.text.replaceAll(/\s+/g, ' ').trim().slice(0, MAX_ENTRY_CHARS);
    const key = comparable(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    fresh.push({ date: entry.date, text });
  }
  return { added: fresh.length, entries: [...fresh, ...existing].slice(0, MAX_REFERENCE_ENTRIES) };
};

/**
 * The receiver for the `knowledge` route of the self-evolution router: appends reference data to
 * the agent's {@link REFERENCE_KNOWLEDGE_FILENAME}. Every rewrite of an existing document goes
 * through the document's own history, so an entry the user did not want can be rolled back there
 * or simply deleted from the document.
 */
export class ReferenceKnowledgeService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /** Returns how many entries were new; 0 when all were already listed. */
  append = async (agentId: string, entries: ReferenceKnowledgeEntry[]): Promise<number> => {
    if (entries.length === 0) return 0;
    const documents = new AgentDocumentsService(this.db, this.userId, this.workspaceId);
    const existing = await documents.getDocument(agentId, REFERENCE_KNOWLEDGE_FILENAME);
    const merged = mergeReferenceKnowledge(parseReferenceKnowledge(existing?.content), entries);
    if (merged.added === 0) return 0;

    const content = renderReferenceKnowledge(merged.entries);
    if (existing) {
      await documents.upsertDocumentByFilename({
        agentId,
        content,
        filename: REFERENCE_KNOWLEDGE_FILENAME,
      });
    } else {
      // System-sourced: the agent's document size quota is for what the user writes.
      await documents.upsertDocument({
        agentId,
        content,
        filename: REFERENCE_KNOWLEDGE_FILENAME,
        source: 'system',
      });
    }
    log('agent=%s added %d reference entries', agentId, merged.added);
    return merged.added;
  };
}
