// A shared topic is read-only: the page never starts a run, so it never builds
// a client-side model runtime (every provider SDK and the model bank).
export const initializeWithClientStore = async (): Promise<never> => {
  throw new Error('initializeWithClientStore is not available on the share page');
};
