/**
 * Shared tool filtering logic used across both runtime (ToolsEngine)
 * and display layer (selectors)
 */
import { AuvManifest } from '@lobechat/builtin-tool-auv';
import { LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { PhoneUseManifest } from '@lobechat/builtin-tool-phone-use';
import { isToolEnabledByFeatureFlags } from '@lobechat/builtin-tools/featureGates';
import { isDesktop } from '@lobechat/const';

import { getServerConfigStoreState } from '@/store/serverConfig';

/**
 * Check if a tool should be enabled based on platform-specific constraints
 * @param toolId - The tool identifier to check
 * @returns true if the tool should be enabled, false otherwise
 */
export const shouldEnableTool = (toolId: string): boolean => {
  // Feature-flagged tools (e.g. builtin-dashboard) are not listed or offered while off.
  if (!isToolEnabledByFeatureFlags(toolId, getServerConfigStoreState()?.featureFlags)) return false;

  // These executors call Electron IPC and cannot run in a plain web client.
  if (
    toolId === LocalSystemManifest.identifier ||
    toolId === AuvManifest.identifier ||
    toolId === PhoneUseManifest.identifier
  ) {
    return isDesktop;
  }

  return true;
};

/**
 * Filter tool IDs based on platform constraints
 * @param toolIds - Array of tool identifiers to filter
 * @returns Filtered array of tool identifiers
 */
export const filterToolIds = (toolIds: string[]): string[] => {
  return toolIds.filter(shouldEnableTool);
};
