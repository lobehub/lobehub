import { TRPCError } from '@trpc/server';
import pMap from 'p-map';

import type { TraceObjects } from './codec';

export async function purgeTracePage(
  objects: Pick<TraceObjects, 'listFileKeys' | 'deleteFile'>,
  root: string,
) {
  if (!/^agent-traces\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}\/$/.test(root))
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid archive prefix' });
  const keys = await objects.listFileKeys(root, 65);
  const owned = keys
    .filter(
      (key) =>
        key.startsWith(root) &&
        /^(?:[a-f0-9]{64}|directory-[a-f0-9]{64}\.json|snapshot-[1-9]\d*\.json)\.zst$/.test(
          key.slice(root.length),
        ),
    )
    .slice(0, 64);
  // Stop issuing deletes on storage failure but let in-flight requests
  // settle before the next page starts. The failed page stays retryable.
  const failures: unknown[] = [];
  await pMap(
    owned,
    async (key) => {
      if (failures.length) return;
      try {
        await objects.deleteFile(key);
      } catch (error) {
        failures.push(error);
      }
    },
    { concurrency: 4 },
  );
  if (failures.length) throw failures[0];
  return keys.length < 65;
}
