export interface ListAutoMemoryUserIdsOptions {
  /** Return users whose id sorts after this one; omit for the first page. */
  afterUserId?: string;
  limit: number;
}

/**
 * Users whose conversations are turned into memories without them asking, in id order.
 *
 * None here: automatic extraction spends the deployment's own model budget, so a deployment
 * decides who gets it.
 */
export const listAutoMemoryUserIds = async (
  _options: ListAutoMemoryUserIdsOptions,
): Promise<string[]> => [];

/** Billing metadata of the model calls automatic memory makes; the user never asked for them. */
export const AUTO_MEMORY_BILLING_METADATA: Record<string, unknown> = {};
