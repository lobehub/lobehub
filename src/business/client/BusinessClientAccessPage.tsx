import type { ReactNode } from 'react';

import type { OidcClientMetadata } from '@/types/oidc';

export interface ClientAccessPageProps {
  clientId: string;
  clientMetadata: OidcClientMetadata;
  /** The OIDC interaction id the page submits to `/oidc/consent`. */
  uid: string;
}

export interface BusinessClientAccessPageProps extends ClientAccessPageProps {
  /** The generic invite-code page, for clients the deployment has no page of its own for. */
  fallback: ReactNode;
}

/**
 * The page shown when a gated OIDC client denies the signed-in user. A deployment may give a
 * client its own page (reusing `AccessCodeActions` for the code form); the default shows the
 * generic invite-code page.
 */
const BusinessClientAccessPage = ({ fallback }: BusinessClientAccessPageProps) => fallback;

export default BusinessClientAccessPage;
