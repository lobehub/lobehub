export interface SkillSyncBroadcastEvents {
  /** An automatic run changed skill folders or the library, or the setting changed. */
  skillSyncUpdated: (params: void) => void;
}
