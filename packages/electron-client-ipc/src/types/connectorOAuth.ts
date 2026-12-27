export interface ConnectorOAuthRequest {
  authorizationUrl: string;
  /**
   * The server's callback page that reports the result. Without it, the page at
   * the authorization URL's `redirect_uri`.
   */
  callbackUrl?: string;
  connectorId: string;
  freshSession?: boolean;
  requestId?: string;
}

export type ConnectorOAuthResult = 'success' | 'dismissed' | 'failed' | 'timeout';

export interface ConnectorOAuthIpc {
  /**
   * Whether `authorize` follows `callbackUrl`. A renderer can be newer than the
   * app it runs in, where this method does not exist and the call rejects.
   */
  acceptsCallbackUrl: () => Promise<boolean>;
  authorize: (params: ConnectorOAuthRequest) => Promise<ConnectorOAuthResult>;
  cancel: (params: { requestId: string }) => Promise<void>;
}
