import { CloudSandboxIdentifier } from '@lobechat/builtin-tool-cloud-sandbox';
import { ImageGenerationIdentifier } from '@lobechat/builtin-tool-image-generation';
import { SkillsIdentifier } from '@lobechat/builtin-tool-skills';
import { builtinToolIdentifierCandidates } from '@lobechat/types';
import { and, eq, inArray, or, sql } from 'drizzle-orm';

import { generations, messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

/** With the ids they had before a rename: a conversation keeps the one its call was made under. */
const EXPORT_TOOLS = [CloudSandboxIdentifier, SkillsIdentifier].flatMap(
  builtinToolIdentifierCandidates,
);
const IMAGE_TOOLS = builtinToolIdentifierCandidates(ImageGenerationIdentifier);

/**
 * Whether a file of this account came out of this very conversation: a picture it generated, or a
 * file its sandbox exported. For a visitor of a shared Agent such a file is theirs to use although
 * it may not be stamped with them. Read from what the tools recorded, never from text: a tool can
 * be made to print any id.
 */
export const isMadeInConversation = async (
  db: LobeChatDatabase,
  { fileId, topicId, userId }: { fileId: string; topicId: string; userId: string },
): Promise<boolean> => {
  const [made] = await db
    .select({ id: messagePlugins.id })
    .from(messagePlugins)
    .innerJoin(messages, eq(messages.id, messagePlugins.id))
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.userId, userId),
        or(
          and(
            inArray(messagePlugins.identifier, EXPORT_TOOLS),
            eq(messagePlugins.apiName, 'exportFile'),
            sql`${messagePlugins.state} ->> 'fileId' = ${fileId}`,
          ),
          and(
            inArray(messagePlugins.identifier, IMAGE_TOOLS),
            eq(messagePlugins.apiName, 'generateImage'),
            sql`exists (
              select 1 from ${generations}
              where ${generations.fileId} = ${fileId} and ${generations.userId} = ${userId}
                and ${messagePlugins.state} -> 'generations'
                  @> jsonb_build_array(jsonb_build_object('generationId', ${generations.id}))
            )`,
          ),
        ),
      ),
    )
    .limit(1);
  return !!made;
};
