/** Who judges what of its context a turn of the Go engine may still read. */
export type SourceCheckBy =
  /** This server, and the engine compares the answers with its own. */
  | 'compared'
  /** The engine, which leaves to this server what it cannot tell. */
  | 'engine'
  /** This server. */
  | 'host';

/**
 * The rules are the same either way. Asked once for each turn, when it is accepted, so it answers
 * from memory. Without the rights of its `grants.sql`, the engine asks this server as before.
 */
export const agentRuntimeSourceCheck = async (): Promise<SourceCheckBy> => 'host';
