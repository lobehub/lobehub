import type {
  LocalSkillContent,
  SkillSyncEntry,
  SkillSyncOutcome,
} from '@lobechat/electron-client-ipc';

import { type ElectronState } from '../initialState';
import { SKILL_SYNC_KEY } from '../projection';

const snapshot = (s: ElectronState) => s.skillSyncMap[SKILL_SYNC_KEY];

/** The folder that follows a library skill; one that merely shares its name is not it. */
const linkedEntry =
  (skillId: string) =>
  (s: ElectronState): SkillSyncEntry | undefined =>
    snapshot(s)?.entries.find(({ id, shadows }) => id === skillId && !shadows);

/** Folders with no library skill of their own. */
const localEntries = (s: ElectronState): SkillSyncEntry[] =>
  snapshot(s)?.entries.filter(({ id, shadows }) => !id || shadows) ?? [];

/** What the last automatic run said about a skill it left behind. */
const problemOf =
  (name: string | undefined) =>
  (s: ElectronState): SkillSyncOutcome | undefined =>
    name ? snapshot(s)?.problems.find((problem) => problem.name === name) : undefined;

const localContent =
  (dir: string | undefined) =>
  (s: ElectronState): LocalSkillContent | undefined =>
    dir ? s.localSkillMap[dir] : undefined;

export const skillSyncSelectors = {
  linkedEntry,
  localContent,
  localEntries,
  problemOf,
  snapshot,
};
