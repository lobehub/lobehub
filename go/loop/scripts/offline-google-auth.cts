// Replaces google-auth-library in record-requests.mts, which would ask Google for a token.
export class GoogleAuth {
  getRequestHeaders = async () => new Headers({ authorization: 'Bearer offline' });
}
