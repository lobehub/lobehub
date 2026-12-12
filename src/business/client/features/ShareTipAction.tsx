export interface ShareTipActionProps {
  /** The shared Agent whose funds for visitor replies ran out. */
  agentId: string;
  /** The visitor's conversation with that Agent. */
  channelId: string;
  /** The refused reply, which a tip lets run again. */
  jobId: string;
}

/**
 * What a visitor can do when a shared Agent's funds for visitor replies ran out, shown in the
 * Agent's failure reply. Nothing by default: a deployment that lets visitors tip a share
 * provides it.
 */
export default function ShareTipAction(_props: ShareTipActionProps) {
  return null;
}
