import {
  agentShareFileAccessScope,
  type AgentShareVisitorIds,
  ordinaryFileAccessScope,
} from '@lobechat/types';
import { and, inArray } from 'drizzle-orm';

import { files } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { fileMatchesAccessScope } from '@/database/utils/fileVisibility';
import { buildWorkspaceWhere } from '@/database/utils/workspace';

import { revoked } from './scope';

type Owner = {
  userId: string;
  workspaceId?: string | null;
  agentShare?: AgentShareVisitorIds;
};

export async function verifyFiles(db: LobeChatDatabase, owner: Owner, fileIds?: string[]) {
  if (!fileIds?.length) return;
  const scope = { userId: owner.userId, workspaceId: owner.workspaceId ?? undefined };
  const access = owner.agentShare
    ? agentShareFileAccessScope(owner.agentShare)
    : ordinaryFileAccessScope;
  const accessible = await db
    .select({ id: files.id })
    .from(files)
    .where(
      and(
        buildWorkspaceWhere(scope, files),
        fileMatchesAccessScope(files.metadata, access),
        inArray(files.id, fileIds),
      ),
    );
  if (accessible.length !== new Set(fileIds).size) revoked();
}
