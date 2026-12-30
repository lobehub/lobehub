// A host repo's overlay reads the active workspace here, and with it the whole
// workspace store. The worker sends no request that needs these headers.
export const getBusinessTrpcHeaders = async (): Promise<Record<string, string>> => ({});
