import type { AgentShareVisitorContext } from '@lobechat/types';

/**
 * Whether a share visitor may use the computers of the owner. Not so for one who
 * works behind a fence on a cloud machine, which `deviceRun` says: an engine that
 * does not know the fence then runs nothing on any device.
 */
export const mayUseOwnComputers = ({
  canUseDevice,
  visitorFence,
}: Pick<AgentShareVisitorContext, 'canUseDevice' | 'visitorFence'>) =>
  canUseDevice === true && !visitorFence;

/** What the engine needs to send a visitor's calls behind their fence. */
export const visitorFenceOf = (visitor?: AgentShareVisitorContext) =>
  visitor?.visitorFence && {
    ...visitor.visitorFence,
    agentId: visitor.agentId,
    visitorUserId: visitor.visitorUserId,
  };
