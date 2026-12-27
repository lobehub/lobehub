/**
 * Business slot: whether this deployment records an Agent's deliveries.
 *
 * Deliveries are settled and judged by the hosted service, so the open-source
 * default reports "not supported", which hides the Deliveries profile tab.
 */
export const useAgentDeliveriesSupported = (_agentId?: null | string): boolean => false;
