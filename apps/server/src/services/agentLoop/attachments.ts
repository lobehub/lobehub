import { create } from '@bufbuild/protobuf';
import {
  agentShareFileAccessScope,
  type AgentShareVisitorIds,
  ordinaryFileAccessScope,
} from '@lobechat/types';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { documents, files, messages, messagesFiles } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notFileBackedPlaceholder } from '@/database/utils/fileBackedPlaceholder';
import { fileMatchesAccessScope } from '@/database/utils/fileVisibility';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { MaterialSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { revoked, sha256 } from './state';

type Owner = {
  userId: string;
  workspaceId?: string | null;
  agentShare?: AgentShareVisitorIds;
};

function access(owner: Owner) {
  const scope = { userId: owner.userId, workspaceId: owner.workspaceId ?? undefined };
  const fileScope = owner.agentShare
    ? agentShareFileAccessScope(owner.agentShare)
    : ordinaryFileAccessScope;
  return {
    scope,
    allowed: and(
      buildWorkspaceWhere(scope, files),
      fileMatchesAccessScope(files.metadata, fileScope),
    ),
  };
}

export async function verifyFiles(db: LobeChatDatabase, owner: Owner, fileIds?: string[]) {
  if (!fileIds?.length) return;
  const accessible = await db
    .select({ id: files.id })
    .from(files)
    .where(and(access(owner).allowed, inArray(files.id, fileIds)));
  if (accessible.length !== new Set(fileIds).size) revoked();
}

/** Select the same first parsed document as DocumentModel.findByFileId,
 * without transferring an unbounded document or signing private URLs.
 * The file join enforces the originating user, topic and visitor grant. */
export async function readAttachments(
  db: LobeChatDatabase,
  owner: Owner & { topicId: string },
  messageIds: string[],
  fileIds?: string[],
) {
  if (!messageIds.length) return [];
  const { scope, allowed } = access(owner);
  const parsed = db
    .select({
      docId: documents.id,
      updated: documents.updatedAt,
      chars: documents.totalCharCount,
      text: sql<string | null>`left(${documents.content}, 32768)`.as('excerpt'),
    })
    .from(documents)
    .where(
      and(
        eq(documents.fileId, files.id),
        buildWorkspaceWhere(scope, documents),
        notFileBackedPlaceholder(),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id))
    .limit(1)
    .as('parsed');
  return db
    .select({
      id: files.id,
      name: files.name,
      mime: files.fileType,
      updated: files.updatedAt,
      messageId: messagesFiles.messageId,
      url: files.url,
      doc: { docId: parsed.docId, updated: parsed.updated, chars: parsed.chars, text: parsed.text },
    })
    .from(messagesFiles)
    .innerJoin(messages, eq(messages.id, messagesFiles.messageId))
    .leftJoin(files, and(eq(files.id, messagesFiles.fileId), allowed))
    .leftJoinLateral(parsed, sql`true`)
    .where(
      and(
        buildWorkspaceWhere(scope, messages),
        eq(messages.topicId, owner.topicId),
        inArray(messages.id, messageIds),
        fileIds?.length ? inArray(messagesFiles.fileId, fileIds) : undefined,
      ),
    )
    .orderBy(messagesFiles.messageId, messagesFiles.fileId);
}

export function attachmentMaterial(
  file: Awaited<ReturnType<typeof readAttachments>>[number],
  required: boolean,
) {
  if (!file.id || !file.name || !file.mime) {
    if (required) revoked();
    return;
  }
  const excerpt = file.doc?.text;
  const text =
    excerpt == null
      ? file.name
      : JSON.stringify({
          name: file.name,
          excerpt,
          characters: file.doc?.chars,
          truncated: (file.doc?.chars ?? 0) > excerpt.length,
        });
  const digest = sha256(
    JSON.stringify([file.id, file.updated, file.doc?.docId, file.doc?.updated, text]),
  );
  return create(MaterialSchema, {
    id: file.id,
    attachmentRef: file.id,
    kind: excerpt == null ? 'file' : 'excerpt',
    mediaType: file.mime,
    origin: 'attachment:' + file.messageId,
    required,
    text,
    version: BigInt('0x' + digest.slice(0, 12)) || 1n,
  });
}
