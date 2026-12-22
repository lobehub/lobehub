import { DEFAULT_PREFERENCE } from '@lobechat/const';

import { type UserState } from '@/store/user/initialState';

export const labPreferSelectors = {
  enableAgentGraphConfig: (s: UserState): boolean =>
    s.preference.lab?.enableAgentGraphConfig ??
    DEFAULT_PREFERENCE.lab?.enableAgentGraphConfig ??
    false,
  enableAgentIdentity: (s: UserState): boolean => s.preference.lab?.enableAgentIdentity ?? false,
  enableArtifactDeployment: (s: UserState): boolean =>
    s.preference.lab?.enableArtifactDeployment ?? false,
  enableClaudeCodeSdk: (s: UserState): boolean => s.preference.lab?.enableClaudeCodeSdk ?? false,
  enableCodexAppServer: (s: UserState): boolean => s.preference.lab?.enableCodexAppServer ?? false,
  enableDeviceStreaming: (s: UserState): boolean =>
    s.preference.lab?.enableDeviceStreaming ?? false,
  enableDeviceTunnel: (s: UserState): boolean => s.preference.lab?.enableDeviceTunnel ?? false,
  enableDesktopSplitView: (s: UserState): boolean =>
    s.preference.lab?.enableDesktopSplitView ?? false,
  enableEvalCapture: (s: UserState): boolean => s.preference.lab?.enableEvalCapture ?? false,
  enableImessage: (s: UserState): boolean => s.preference.lab?.enableImessage ?? false,
  /** On by default: only an explicit `false` turns nightly review off (see the server gate). */
  enableNightlyReview: (s: UserState): boolean => s.preference.lab?.enableNightlyReview ?? true,
  enablePageCollab: (s: UserState): boolean => s.preference.lab?.enablePageCollab ?? false,
  enableOAuthApps: (s: UserState): boolean => s.preference.lab?.enableOAuthApps ?? false,
  enableSelfLearning: (s: UserState): boolean => s.preference.lab?.enableSelfLearning ?? false,
  enableProjects: (s: UserState): boolean => s.preference.lab?.enableProjects ?? false,
  enableTaskVerify: (s: UserState): boolean => s.preference.lab?.enableTaskVerify ?? false,
  enableTopicBugReport: (s: UserState): boolean => s.preference.lab?.enableTopicBugReport ?? false,
  showHarnessSettings: (s: UserState): boolean => s.preference.lab?.showHarnessSettings ?? false,
};
