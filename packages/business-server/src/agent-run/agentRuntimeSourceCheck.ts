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
 * from memory. Say `engine` only when the account of the engine has the rights that its
 * `grants.sql` lists: it asks this server as before without them.
 */
export const agentRuntimeSourceCheck = async (): Promise<SourceCheckBy> => 'host';
