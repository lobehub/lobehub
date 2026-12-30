/**
 * The OIDC service did not say which key has signed a token, so nobody knows whether the token is
 * valid. It must not be answered like an invalid one: clients sign the user out on that.
 */
export class TokenKeysUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super('The keys of the OIDC service are not available right now', options);
    this.name = 'TokenKeysUnavailableError';
  }
}
