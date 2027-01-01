export interface SkillSyncBroadcastEvents {
  /**
   * Skill files were written, on this computer or in the library, also by what the person
   * asked for. For what is on screen: it does not mean a new comparison is due.
   */
  skillFilesUpdated: (params: void) => void;
  /** An automatic run changed skill folders or the library, or the setting changed. */
  skillSyncUpdated: (params: void) => void;
}
