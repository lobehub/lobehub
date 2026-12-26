export interface ConnectorTokenRenewal {
  /** How LobeHub is known to the other service. */
  clientId?: string;
  connectorId: string;
  /** The authorization server that renewed the token. */
  issuer: string;
}

/**
 * Called after a connector has renewed its token. A deployment can count which client ids are still
 * in use before it retires one. Must not block.
 */
export const onConnectorTokenRenewed = (_renewal: ConnectorTokenRenewal): void => {};
