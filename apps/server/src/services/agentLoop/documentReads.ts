import { collectDocumentReads } from '@lobechat/context-engine';
import { sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';

import type { HostSources } from './sources';
import { sha256 } from './state';

/** The row versions that decide whether these documents may still be read. The
 * agent's own documents, files and knowledge bases are in `sourceClock`. A read
 * names a document, the file behind it, or its binding to an agent. */
export function documentReadStamp(ids: string[]) {
  const listed = sql.join(
    ids.map((id) => sql`${id}`),
    sql`,`,
  );
  return sql<string>`jsonb_build_array(
    (select jsonb_build_array(count(*),sum(xmin::text::bigint)) from documents
      where id in (${listed}) or file_id in (${listed})),
    (select jsonb_build_array(count(*),sum(xmin::text::bigint)) from files where id in (${listed})),
    (select jsonb_build_array(count(*),sum(xmin::text::bigint)) from agent_documents
      where id::text in (${listed}) or document_id in (${listed})),
    (select jsonb_build_array(count(*),sum(b.xmin::text::bigint),sum(k.xmin::text::bigint))
      from knowledge_base_files b join knowledge_bases k on k.id=b.knowledge_base_id
      where b.file_id in (${listed}))
  )::text`;
}

/** The history repeats what earlier turns read. Remember which documents that
 * was, so losing one of them compiles the history again without it. */
export async function bindDocumentReads(
  db: LobeChatDatabase,
  messages: readonly unknown[],
): Promise<HostSources['documentReads']> {
  const ids = [...new Set(collectDocumentReads(messages).map((read) => read.documentId))].sort();
  if (!ids.length) return;
  const { rows } = await db.execute<{ stamp: string }>(
    sql`select ${documentReadStamp(ids)} as stamp`,
  );
  return { ids, revision: sha256(rows[0].stamp) };
}
