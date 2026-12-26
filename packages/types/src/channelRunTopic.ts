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
  /**
   * The run executed as the Agent's owner for someone who may not use the Agent themselves (a
   * shared Agent's requester). It is that person's conversation: the owner sees it listed, but
   * cannot open or continue it.
   */
  forGuest?: boolean;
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

/** What a Channel run topic has beyond a regular topic, as a row of its Agent's topic list. */
export type ChannelRunTopicSource = Pick<
  ChannelRunTopic,
  'channel' | 'forGuest' | 'preview' | 'requester' | 'thread'
>;

/**
 * A Channel run topic with its transcript, read-only. Only released clients still read it: runs
 * now open as regular conversations.
 */
export interface ChannelRunTopicDetail {
  /** Requests carry the requester as their sender. */
  messages: UIChatMessage[];
  topic: ChannelRunTopic & { agentId: string };
}
