import type { UIChatMessage } from '@lobechat/types';
import { sql } from 'drizzle-orm';

import { messages } from '../../schemas';

/**
 * Tool result bodies larger than this many bytes stay in the database on a
 * projected UI read (see `QueryMessageParams.omitOversizedToolContent`).
 *
 * Bytes rather than characters: `octet_length` reads the stored size without
 * detoasting the value, so a small body is never scanned to be measured.
 */
export const OVERSIZED_TOOL_CONTENT_BYTES = 64 * 1024;

const isOversizedToolContent = sql`(
  ${messages.role} = 'tool' AND octet_length(${messages.content}) > ${OVERSIZED_TOOL_CONTENT_BYTES}
)`;

/** `messages.content`, with an oversized tool result body left in the database. */
export const viewModelToolContent = sql<string | null>`CASE
  WHEN ${isOversizedToolContent} THEN ''
  ELSE ${messages.content}
END`;

/**
 * The character length of the body {@link viewModelToolContent} left out, or
 * `null` when it kept the body. Postgres counts code points, so a body with
 * characters outside the BMP comes out a little shorter than its JS length;
 * readers only use the length to tell a finished, non-empty result apart.
 */
export const omittedToolContentLength = sql<number | null>`CASE
  WHEN ${isOversizedToolContent} THEN length(${messages.content})
END`;

/** What a read that keeps every body selects in place of {@link omittedToolContentLength}. */
export const noOmittedToolContent = sql<number | null>`NULL::integer`;

/**
 * Turn a row read with {@link viewModelToolContent} into what
 * `projectToolViewModels` would have made of the whole body: no body, its
 * length pinned, and the card told to fetch the stored payload when it opens.
 * Every projector drops a non-empty body, so nothing the projection keeps is lost.
 */
export const markOmittedToolContent = <T extends { omittedToolContentLength: number | null }>({
  omittedToolContentLength,
  ...row
}: T): Omit<T, 'omittedToolContentLength'> &
  Partial<Pick<UIChatMessage, 'contentLength' | 'payloadOmitted'>> =>
  typeof omittedToolContentLength === 'number'
    ? { ...row, contentLength: omittedToolContentLength, payloadOmitted: 'render' }
    : row;
