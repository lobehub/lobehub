const FROM_RESPONSE = Symbol('address from a response');

/**
 * Requests an address that the response of a provider named, such as the one of a
 * task to poll. Use it for every such request.
 *
 * The host may differ from the one of the first request, so the server cannot tell
 * by the host that both belong to the same endpoint. The mark says so, and one policy
 * applies to both. Without a typed address, and in a browser, this is a plain `fetch`.
 */
export const fetchResponseAddress = (url: string, init?: RequestInit) =>
  fetch(url, { ...init, [FROM_RESPONSE]: true } as RequestInit);

export const isResponseAddressRequest = (init?: RequestInit) => !!init && FROM_RESPONSE in init;
