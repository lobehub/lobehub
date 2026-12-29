import type { ReactNode } from 'react';

export interface HeteroDeviceBrainHintParams {
  activeDeviceId?: string;
  agentId?: string;
  enabled: boolean;
  executionTarget?: string;
  providerType?: string;
}

export interface HeteroDeviceBrainHint {
  /** Gateway deviceId of the coding plan's bound Brain cloud device. */
  brainDeviceId?: string;
  /** Display name of the coding plan's Brain cloud device, when known. */
  brainDeviceName?: string;
  /** Short badge shown beside the Brain device in the cloud machine list. */
  brainTag?: string;
  /** Optional subtle footer note rendered at the bottom of the execution environment popover. */
  footer?: ReactNode;
  /**
   * Gateway deviceId of the Brain cloud machine that must be awake for the current split
   * Brain-Hand run (e.g. a local/private device or Cloud Sandbox running via a Claude coding
   * plan). Undefined for co-located runs, own-login runs, and API plans.
   */
  wakeDeviceId?: string;
}

const EMPTY_HINT: HeteroDeviceBrainHint = {};

/**
 * Identifies the coding-plan Brain cloud device for an agent in the Topic execution target
 * switcher so users know switching execution devices does not change their Brain binding.
 * Empty in the open-source build.
 */
export const useHeteroDeviceBrainHint = (
  _params: HeteroDeviceBrainHintParams,
): HeteroDeviceBrainHint => EMPTY_HINT;
