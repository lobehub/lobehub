import { createHash } from 'node:crypto';

export function taskId(...parts: (string | number)[]) {
  const hex = createHash('sha256')
    .update(JSON.stringify(['agent-turn', 1, ...parts]))
    .digest('hex');
  return [
    'a17' + hex.slice(3, 8),
    hex.slice(8, 12),
    '8' + hex.slice(13, 16),
    '8' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

export type TaskOwner = { userId: string; workspaceId?: string | null };
export const taskScope = (owner: TaskOwner) => ({
  userId: owner.userId,
  workspaceId: owner.workspaceId ?? null,
});
