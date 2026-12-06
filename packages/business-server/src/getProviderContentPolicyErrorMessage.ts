export const getProviderContentPolicyErrorMessage = async (_params: {
  error: unknown;
  /**
   * The generation batch that failed. Lets the business layer recognize a failure it already
   * recorded for the same batch instead of counting it a second time.
   */
  generationBatchId?: string;
  model?: string;
  provider: string;
  trigger?: string;
  userId?: string;
}): Promise<string | undefined> => undefined;
