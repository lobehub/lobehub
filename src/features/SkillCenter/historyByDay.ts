import type { SkillSyncChange, SkillSyncRecord } from '@lobechat/electron-client-ipc';
import dayjs from 'dayjs';

export interface SyncedSkill extends SkillSyncChange {
  at: number;
  key: string;
  trigger: SkillSyncRecord['trigger'];
}

/** One line for each skill of each run, by day, newest first as the records come. */
export const historyByDay = (
  history: SkillSyncRecord[],
): { day: string; items: SyncedSkill[] }[] => {
  const days = new Map<string, SyncedSkill[]>();
  for (const { at, changes, trigger } of history) {
    const day = dayjs(at).format('YYYY-MM-DD');
    const items = days.get(day) ?? [];
    items.push(
      ...changes.map((change) => ({
        ...change,
        at,
        key: `${at}:${change.direction}:${change.name}`,
        trigger,
      })),
    );
    days.set(day, items);
  }
  return [...days].map(([day, items]) => ({ day, items }));
};
