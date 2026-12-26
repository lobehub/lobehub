import { createHash } from 'node:crypto';

/**
 * Whether this install is inside a staged rollout. The bucket is a stable hash of a
 * per-install seed and the version, so the same install keeps its answer across checks
 * and different versions sample different installs.
 */
export const isInRollout = (seed: string, version: string, rollout: number): boolean => {
  if (rollout >= 1) return true;
  const digest = createHash('sha256')
    .update(seed + version)
    .digest();
  return digest.readUInt32BE(0) / 2 ** 32 < rollout;
};
