/** Why the server refused to change the engine of an agent or a topic, when it did. */
export const harnessRefusal = (error: unknown): string | undefined => {
  const data = (
    error as { data?: { errorData?: { code?: unknown; reason?: unknown } } } | null | undefined
  )?.data?.errorData;
  return data?.code === 'HarnessChangeRefused' && typeof data.reason === 'string'
    ? data.reason
    : undefined;
};
