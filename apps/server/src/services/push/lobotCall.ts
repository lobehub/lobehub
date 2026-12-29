import debug from 'debug';
import pMap from 'p-map';

import { deletePushTokensByExpoTokens, PushTokenModel } from '@/database/models/pushToken';
import { serverDB } from '@/database/server';

import { getApnsConfig, sendApnsAlert } from './apns';
import { LOBOT_VOIP_APNS_TOPIC } from './constants';

const log = debug('lobe-notification:lobot-call');

/** How long an incoming call may still ring. A phone that gets the push later shows it as missed. */
export const LOBOT_CALL_RING_MS = 45_000;

/** APNs refuses a larger payload, and a picture inlined as a data URL is larger on its own. */
const MAX_AVATAR_LENGTH = 1024;
const MAX_NAME_LENGTH = 100;

/** An Agent calling a person, as their phone receives it. */
export interface LobotCall {
  agentAvatar?: string | null;
  agentId: string;
  agentName: string;
  /** The conversation the call belongs to. */
  channelId: string;
  /** Names the call: a phone that gets it twice rings once. */
  id: string;
  /** What the Agent says first when the person picks up. */
  opening: string;
  workspaceId?: string;
}

export interface LobotCallResult {
  failedReason?: 'all_send_failed' | 'apns_not_configured' | 'no_tokens';
  /** How many phones APNs took the call for. Not a sign that one rang, or was answered. */
  phones: number;
}

/** Ring every phone where `userId` is signed in to Lobot. */
export const ringLobotPhones = async (
  userId: string,
  { agentAvatar, agentName, workspaceId, ...call }: LobotCall,
): Promise<LobotCallResult> => {
  const tokens = await new PushTokenModel(serverDB, userId).listByUserId('lobot-voip');
  if (tokens.length === 0) return { failedReason: 'no_tokens', phones: 0 };

  const config = getApnsConfig();
  if (!config) return { failedReason: 'apns_not_configured', phones: 0 };

  const payload = {
    aps: {},
    call: {
      ...call,
      agentAvatar: agentAvatar && agentAvatar.length <= MAX_AVATAR_LENGTH ? agentAvatar : null,
      agentName: agentName.slice(0, MAX_NAME_LENGTH),
      expiresAt: new Date(Date.now() + LOBOT_CALL_RING_MS).toISOString(),
      userId,
      ...(workspaceId && { workspaceId }),
    },
    type: 'agent_call',
  };
  const results = await pMap(
    tokens,
    async ({ apnsEnvironment, deviceId, expoToken }) => {
      const result = await sendApnsAlert(config, {
        environment: apnsEnvironment ?? 'production',
        // A call that cannot reach the phone now must not ring it later.
        expiration: 0,
        payload,
        pushType: 'voip',
        token: expoToken,
        topic: LOBOT_VOIP_APNS_TOPIC,
      });
      if (!result.ok) log('APNs rejected deviceId=%s reason=%s', deviceId, result.reason);
      return { ...result, expoToken };
    },
    { concurrency: 5 },
  );

  await deletePushTokensByExpoTokens(
    serverDB,
    results.filter((result) => result.deadToken).map((result) => result.expoToken),
  );

  const phones = results.filter((result) => result.ok).length;
  return phones > 0 ? { phones } : { failedReason: 'all_send_failed', phones };
};
