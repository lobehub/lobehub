import type { LocalSkillContent, SkillSyncSnapshot } from '@lobechat/electron-client-ipc';

import { defineReplica } from '@/libs/replica';

/** This machine has one stable gateway device id, so the replica has one entry. */
export const GATEWAY_STABLE_DEVICE_ID_KEY = 'self';

/** `deviceId: null` = the desktop could not resolve one (signed out of the gateway). */
export interface GatewayStableDeviceId {
  deviceId: string | null;
}

/**
 * This desktop's stable gateway device id. Unlike `gatewayDeviceInfo`, which
 * holds the install's fallback UUID until the gateway connects, this is the
 * user-scoped id the server keys devices by. It paints from local storage on a
 * reload and is re-derived over IPC behind it.
 */
export const gatewayStableDeviceIdResource = defineReplica<string, GatewayStableDeviceId>({
  key: (key) => key,
  name: 'electronGatewayStableDeviceId',
  storage: 'localStorage',
  version: 1,
});

/** This computer has one snapshot per account, so the replica has one entry. */
export const SKILL_SYNC_KEY = 'self';

/**
 * This computer's skill folders compared with the library. Comparing takes seconds, so the
 * last result paints first and is replaced when the new one arrives.
 */
export const skillSyncResource = defineReplica<string, SkillSyncSnapshot>({
  key: (key) => key,
  name: 'electronSkillSync',
  storage: 'localStorage',
  version: 1,
});

/** One skill folder's files by its path. Memory only: the disk is right here. */
export const localSkillResource = defineReplica<string, LocalSkillContent>({
  key: (dir) => dir,
  name: 'electronLocalSkill',
  version: 1,
});
