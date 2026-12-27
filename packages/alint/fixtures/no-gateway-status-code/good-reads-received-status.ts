// Fixture: client and retry code that only reads the 502 / 504 it received.
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

const describeFailure = (status: number) => {
  if (status === 502 || status === 503) return 'The service could not be reached.';
  if (status === 504) return 'The service did not answer in time; it may still be running.';
  return `Request failed (HTTP ${status})`;
};

export const fetchWithRetry = async (url: string, attempts = 3): Promise<Response> => {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url);
    if (res.ok || attempt >= attempts || !RETRYABLE_STATUSES.has(res.status)) {
      if (!res.ok) console.warn(describeFailure(res.status));
      return res;
    }
    await new Promise((resolve) => setTimeout(resolve, 2 ** attempt * 100));
  }
};
