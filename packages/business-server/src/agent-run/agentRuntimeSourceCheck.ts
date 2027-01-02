/** Who judges what of its context a turn of the Go engine may still read. */
export type SourceCheckBy =
  /** This server, and the engine compares the answers with its own. */
  | 'compared'
  /** The engine, which asks this server nothing about it. */
  | 'engine'
  /** This server. */
  | 'host';

/**
 * The rules are the same either way. Asked once for each turn, when it is accepted, so it answers
 * from memory. The engine needs the rights of its `grants.sql` for it.
 */
export const agentRuntimeSourceCheck = async (): Promise<SourceCheckBy> => 'host';
