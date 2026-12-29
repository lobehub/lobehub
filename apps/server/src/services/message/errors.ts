/**
 * The messages to compress depend on something the caller may no longer read (a file, a document,
 * a library), so no summary may be written from them. Nothing failed: a retry gives the same answer.
 */
export class CompressionSourceRevokedError extends Error {
  constructor() {
    super('Compression source access has been revoked');
    this.name = 'CompressionSourceRevokedError';
  }
}
