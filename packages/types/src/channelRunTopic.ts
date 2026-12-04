import type { ChannelMemberActorType } from './channel';
import type { UIChatMessage } from './message/ui/chat';

/** The member who asked for a Channel run: a person, or another Agent. */
export interface ChannelRunTopicRequester {
  avatar: string | null;
  id: string;
  name: string | null;
  type: ChannelMemberActorType;
}

/**
 * A private run topic an Agent worked in for a Channel request, as the Agent's topics page lists
 * it. The requester always reads their own; the Agent's owner reads everyone's in the Channels
 * they are an active member of.
 */
export interface ChannelRunTopic {
  /** `projectId` places a project Channel's link under its project. */
  channel: { id: string; projectId: string | null; title: string };
  createdAt: Date;
  id: string;
  /**
   * The start of the Channel message that started the topic's first run. Run topics often have no
   * generated title, so this is what names one when `title` is empty.
   */
  preview: string | null;
  requester: ChannelRunTopicRequester | null;
  /** The Thread the runs answered in; null on the Channel's main timeline. */
  thread: { id: string; title: string | null } | null;
  title: string | null;
  /** USD cost of the topic's runs. */
  totalCost: number;
  totalTokens: number;
  updatedAt: Date;
}

/** A Channel run topic with its transcript, read-only. */
export interface ChannelRunTopicDetail {
  /** Requests carry the requester as their sender. */
  messages: UIChatMessage[];
  topic: ChannelRunTopic & { agentId: string };
}
