import type { ReactNode } from 'react';

/** The deployment's main way to get access to a gated OIDC client. */
export interface ClientAccessOffer {
  /** The offer itself, such as a plan card with its purchase action; it leads the page. */
  content: ReactNode;
  /** Page title shown above the offer. */
  title: string;
}

/**
 * Business slot: what the access-code page offers before asking for a code. When it returns an
 * offer, the page leads with it and the code form moves below as the alternative. The open-source
 * build has none, so the page only asks for a code.
 */
export const useBusinessClientAccessOffer = (_clientId: string): ClientAccessOffer | undefined =>
  undefined;
