import { loopAttemptTimingSchema, type LoopOperationTiming } from '@lobechat/types';
import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';

import { assertRetained, publicationRecord } from './read';

const positive = z.number().int().positive();
// A timing lookup must never return the request itself, a provider ID,
// tool arguments or a diagnostic payload, even for an older producer.
const attempt = z.object({
  attemptId: z.string().min(1).max(512),
  completedAtMs: positive.optional(),
  epoch: positive,
  iterationNo: positive,
  model: z.string().min(1),
  provider: z.string().min(1),
  reservedAtMs: positive,
  status: z.enum(['dispatched', 'completed', 'failed', 'unknown']),
  timing: loopAttemptTimingSchema.optional(),
});

export async function retainedTiming(
  db: LobeChatDatabase,
  operationId: string,
  page: { offset: number; limit: number },
): Promise<Pick<LoopOperationTiming, 'attempts' | 'nextOffset'>> {
  const { index, root } = await publicationRecord(db, { operationId });
  const { rows, nextOffset } = await index.attemptPage(page.offset, page.limit);
  const attempts = rows.flatMap((item) => {
    const checked = attempt.safeParse(item);
    return checked.success ? [checked.data] : [];
  });
  await assertRetained(db, operationId, root);
  return { attempts, nextOffset };
}
