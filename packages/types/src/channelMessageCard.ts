import type { A2uiSurfaceRecord } from '@lobehub/a2ui/types';

import type { ChannelMemberGrantStatus } from './channel';
import type { DeviceGrantScope } from './deviceGrant';

/**
 * `metadata.deviceGrant` of the message an Agent posts in its direct conversation with a device
 * owner when someone asks to run it on their private device in a Channel. Only `grantId` is
 * authoritative; the rest is the server's snapshot at request time, so the card reads without
 * the Channel.
 */
export interface ChannelDeviceGrantRequest {
  agentName: string | null;
  channelId: string;
  channelTitle: string;
  deviceId: string;
  deviceName: string | null;
  grantId: string;
  requesterName: string | null;
  requesterUserId: string | null;
  workingDirectory: string;
}

/** A request card as its reader sees it: `expired` once the grant was replaced or removed. */
export type ChannelDeviceGrantCard = ChannelDeviceGrantRequest & {
  /** When a scoped per-person grant ends; null or absent means until revoked. */
  expiresAt?: Date | null;
  /** Which scope was approved; `everyone` is the Channel-wide grant in `channel_member_grants`. */
  scope?: DeviceGrantScope | 'everyone';
  status: ChannelMemberGrantStatus | 'expired';
};

/**
 * `metadata.deviceExecRequest` of the message an Agent posts in its direct conversation with a
 * device's enroller when its run is refused `lh device exec` there for want of a grant. Only
 * `requestId` (a `device_exec_grants` row) is authoritative; the rest is the server's snapshot at
 * request time, so the card reads without the run. Decided with `device.decideDeviceExec`.
 */
export interface ChannelDeviceExecRequest {
  /** The Agent whose run asked, when the request came from one. */
  agentId?: string | null;
  /** The Agent whose run asked. */
  agentName: string | null;
  /** The Channel the run started in, when it came from a Channel job. */
  channelId?: string | null;
  /** Display title of the Channel the run started in, when applicable. */
  channelTitle?: string | null;
  /** The command the run wanted to execute, cut to a short preview. */
  command: string | null;
  deviceId: string;
  deviceName: string | null;
  /** The agent run that asked, when the request came from one. */
  operationId?: string | null;
  requesterName: string | null;
  requesterUserId: string;
  requestId: string;
  /** The workspace the device belongs to; the decision is made in it. */
  workspaceId: string;
}

/**
 * An exec request card as its reader sees it. `approved` carries the grant's expiry and scope;
 * `expired` once the request was withdrawn, a `once` grant was spent, or the grant ended.
 */
export type ChannelDeviceExecRequestCard = ChannelDeviceExecRequest & {
  expiresAt: Date | null;
  lastUsedAt?: Date | null;
  scope?: DeviceGrantScope;
  status: 'approved' | 'expired' | 'pending' | 'rejected';
};

/**
 * `metadata.deviceStreamRequest` of the message an Agent posts in its direct conversation with a
 * computer's owner when a colleague asks to watch or control that computer. Only `requestId` (a
 * `device_exec_grants` row) is authoritative; the rest is the server's snapshot at request time.
 * Decided with `device.decideDeviceStream`, taken back with `device.revokeDeviceStream`.
 */
export interface ChannelDeviceStreamRequest {
  /** What was asked for; `control` includes watching. */
  access: 'control' | 'view';
  /** The Agent the request came through: whose run it is for, or whose profile it was made on. */
  agentId: string;
  agentName: string | null;
  deviceId: string;
  deviceName: string | null;
  /** The run the request is for; the grant can then end with it. */
  operationId: string | null;
  /** Why, in the colleague's words. */
  reason: string | null;
  requesterName: string | null;
  requesterUserId: string;
  requestId: string;
  /** The workspace the computer is shared into; the decision is made in it. */
  workspaceId: string;
}

/**
 * A stream request card as the computer's owner sees it. `expired` once the request was withdrawn,
 * or what it was allowed ended or was taken back.
 */
export type ChannelDeviceStreamRequestCard = ChannelDeviceStreamRequest & {
  /** When an approval ends at the latest; null until there is one. */
  expiresAt: Date | null;
  /** What the owner allowed, which may be less than `access`; null until they did. */
  grantedAccess: 'control' | 'view' | null;
  /** The run in `operationId` has not settled, so an approval may follow it. */
  runActive: boolean;
  status: 'approved' | 'expired' | 'pending' | 'rejected';
  /** Whether an approval ends with the run or lasts until `expiresAt`; null until there is one. */
  until: 'run' | 'time' | null;
};

/**
 * Where a connector an Agent asks for comes from. Catalog sources (`lobehub`, `composio`,
 * `official`) connect through the flow the catalog owns; `custom` is an MCP server outside the
 * catalogs, connected by its URL.
 */
export type ChannelConnectorSource = 'composio' | 'custom' | 'lobehub' | 'official';

/**
 * `metadata.connector` of the card an Agent posts in its own conversation to ask the person to
 * connect a connector it needs; the person connects in place. Only the reader's own connectors
 * decide whether it shows as connected, so the card is a request, never a status.
 */
export interface ChannelConnectorRequest {
  /** The Agent that asked; it uses the connector once the reader connects it. */
  agentId: string;
  /** How a `custom` server authorizes; null for catalog sources, which own their flow. */
  auth: 'none' | 'oauth' | null;
  identifier: string;
  /** Display name; the catalog's label for catalog sources. */
  name: string;
  /** Why the Agent needs it, in its own words; null when it gave none. */
  reason: string | null;
  source: ChannelConnectorSource;
  /** The MCP server of a `custom` connector; null for catalog sources. */
  url: string | null;
}

/**
 * A connector the running Agent asks its requester to connect (`lobe-channel.requestConnector`,
 * `lh connector request`). A catalog identifier is enough; a server outside the catalogs also
 * needs its `url`.
 */
export interface ChannelRequestConnectorParams {
  /** How a server outside the catalogs authorizes; defaults to `oauth`. */
  auth?: 'none' | 'oauth';
  identifier: string;
  /** Display name of a server outside the catalogs; catalog connectors use their own label. */
  name?: string;
  /** One sentence on what the Agent will do with it, shown on the card. */
  reason?: string;
  /** The HTTPS endpoint of an MCP server outside the catalogs. */
  url?: string;
}

/**
 * A saved credential the running Agent asks its requester for (`lobe-channel.requestCredential`,
 * `lh vault request`). The person saves or allows it on the card; the Agent only names it.
 */
export interface ChannelRequestCredentialParams {
  /** The environment variable the Agent needs it in, e.g. `GITHUB_TOKEN`; the first of `keys`. */
  key: string;
  /**
   * Every environment variable the Agent needs together, e.g. `S3_ACCESS_KEY_ID` and
   * `S3_SECRET_ACCESS_KEY`; they go on one card the person answers once. Servers from before
   * several keys per card take only `key`.
   */
  keys?: string[];
  /** One sentence on what the Agent will do with it, shown on the card. */
  reason?: string;
}

/** The card a credential request posted; the person answers it there. */
export interface ChannelCredentialRequestResult {
  /** The first of `keys`. */
  key: string;
  /** Every key the card asks for; absent from servers that took one key per card. */
  keys?: string[];
  messageId: string;
}

/** The card a connector request posted; the person connects from it. */
export interface ChannelConnectorRequestResult {
  messageId: string;
  name: string;
  source: ChannelConnectorSource;
}

/**
 * A card an Agent drew in its reply, stored in `metadata.surfaces` and drawn by `@lobehub/a2ui`:
 * its stored record, with `state` set once a person acted on it.
 */
export type ChannelMessageSurface = A2uiSurfaceRecord;
