import type { GuidedPermission } from '@lobechat/electron-client-ipc';

export type { GuidedPermission } from '@lobechat/electron-client-ipc';

const PANE_ANCHORS: Record<GuidedPermission, string> = {
  // On 27.3 this opens System & App Protection Override. Privacy_AccessibilityApps
  // is the separate pane for assistive technologies.
  accessibility: 'Privacy_Accessibility',
  fullDisk: 'Privacy_AllFiles',
  inputMonitoring: 'Privacy_ListenEvent',
  screen: 'Privacy_ScreenCapture',
};

// Measured from the System Settings accessibility tree; versions not listed
// here center the guide on the whole window rather than guess.
const SIDEBAR_WIDTH_BY_MAJOR: Record<number, number> = {
  27: 232,
};

// macOS 27.3 removed app drops from privacy lists.
export const usesPermissionPicker = (systemVersion: string) => {
  const [major, minor] = systemVersion.split('.').map(Number);
  return major > 27 || (major === 27 && minor >= 3);
};

export const getSettingsPaneUrl = (permission: GuidedPermission, retry = false) => {
  const target = retry
    ? 'com.apple.settings.PrivacySecurity.extension'
    : 'com.apple.preference.security';
  return `x-apple.systempreferences:${target}?${PANE_ANCHORS[permission]}`;
};

export const getSettingsSidebarWidth = (systemVersion: string) =>
  SIDEBAR_WIDTH_BY_MAJOR[Number(systemVersion.split('.')[0])] ?? 0;

export const getAppBundlePath = (executablePath: string) => {
  const index = executablePath.indexOf('.app/');
  return index === -1 ? undefined : executablePath.slice(0, index + 4);
};
