import { DEFAULT_PREFERENCE } from '@lobechat/const';

import { type UserState } from '@/store/user/initialState';

export const labPreferSelectors = {
  enableAgentGraphConfig: (s: UserState): boolean =>
    s.preference.lab?.enableAgentGraphConfig ??
    DEFAULT_PREFERENCE.lab?.enableAgentGraphConfig ??
    false,
  enableClaudeCodeSdk: (s: UserState): boolean => s.preference.lab?.enableClaudeCodeSdk ?? false,
  enableCodexAppServer: (s: UserState): boolean => s.preference.lab?.enableCodexAppServer ?? false,
  enableDeviceStreaming: (s: UserState): boolean =>
    s.preference.lab?.enableDeviceStreaming ?? false,
  enableDesktopSplitView: (s: UserState): boolean =>
    s.preference.lab?.enableDesktopSplitView ?? false,
  enableGoApi: (s: UserState): boolean => s.preference.lab?.enableGoApi ?? false,
  enableImessage: (s: UserState): boolean => s.preference.lab?.enableImessage ?? false,
  /** On by default: only an explicit `false` turns nightly review off (see the server gate). */
  enableNightlyReview: (s: UserState): boolean => s.preference.lab?.enableNightlyReview ?? true,
  enablePageCollab: (s: UserState): boolean => s.preference.lab?.enablePageCollab ?? false,
  enableSelfLearning: (s: UserState): boolean => s.preference.lab?.enableSelfLearning ?? false,
  enableTaskVerify: (s: UserState): boolean => s.preference.lab?.enableTaskVerify ?? false,
  enableTopicBugReport: (s: UserState): boolean => s.preference.lab?.enableTopicBugReport ?? false,
  showContextUsage: (s: UserState): boolean => s.preference.lab?.showContextUsage ?? false,
  showHarnessSettings: (s: UserState): boolean => s.preference.lab?.showHarnessSettings ?? false,
};
