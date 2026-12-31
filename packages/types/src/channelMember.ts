import type {
  ChannelMemberActorType,
  ChannelMemberGrantStatus,
  ChannelMemberRole,
  ChannelMemberStatus,
} from './channel';

/** Where an Agent member runs in this Channel, readable by every member. */
export interface ChannelMemberEnvironmentPreview {
  deviceId: string | null;
  /** The device's friendly name, else its hostname; null when the device row is gone. */
  deviceName: string | null;
  /**
   * The device owner's approval for a private workspace device picked in this Channel;
   * absent when the device needs none (public, personal, or the Agent's own setting).
   */
  grant?: ChannelMemberDeviceGrant;
  workingDirectory: string | null;
}

/** One Agent member's grant on someone's private device, as members of the Channel see it. */
export interface ChannelMemberDeviceGrant {
  /** Who decides it; the client offers approve / reject / revoke to this person only. */
  deviceOwnerId: string;
  id: string;
  status: ChannelMemberGrantStatus;
}

export interface ChannelPublicMember {
  actorType: ChannelMemberActorType;
  agentId: string | null;
  avatar: string | null;
  /**
   * Agent members only: the viewer may open the Agent's own page. False for a workspace
   * colleague's private Agent, another scope's Agent, or one in the recycle bin.
   */
  canOpenAgent?: boolean;
  description: string | null;
  /** Agent members only; null when the Channel sets no device or directory for it. */
  environment?: ChannelMemberEnvironmentPreview | null;
  /** Agent members only: `female`, `male` or `neutral` on its character card; absent when unset. */
  gender?: string;
  id: string;
  /** The member who added this one; null when they joined on their own or the adder is unknown. */
  invitedBy: string | null;
  joinedAt: Date;
  /** An Agent that answers only when @mentioned; see `ChannelMemberConfig.muted`. */
  muted?: boolean;
  name: string | null;
  /**
   * A person's own nickname in this Channel as they set it, null when none. `userName` already
   * prefers it; this is the raw value, for the person to edit. A change resends the member list on
   * sync but not the messages already loaded, so name authors from `userName` by user id.
   */
  nickname?: string | null;
  role: ChannelMemberRole | null;
  status: ChannelMemberStatus;
  /** Timed out until this ISO time, or `'permanent'`; see `ChannelMemberMetadata.timeoutUntil`. */
  timeoutUntil?: string | null;
  userAvatar: string | null;
  userId: string | null;
  userName: string | null;
  username: string | null;
  /** Agent members only: the call voice picked for it; absent while it has the assigned one. */
  voice?: string;
  /**
   * Agent members only: the Agent's own word for working (`chatConfig.workingStatusText`), shown
   * in place of the default working state; null when it sets none. The first one when there are
   * several, for clients that predate `workingStatusTexts`.
   */
  workingStatusText?: string | null;
  /** Every text of `workingStatusText`, when there are several: each reply takes one of them. */
  workingStatusTexts?: string[];
}
