import { isAcceptanceExtensionClient } from '@/libs/oidc-provider/acceptanceReview';
import { webSessionSignIn } from '@/server/services/oidc/webSessionSignIn';

/** The browser extension for acceptances signs in as whoever uses LobeHub in this browser. */
export const GET = webSessionSignIn(({ params }) =>
  isAcceptanceExtensionClient(params.client_id as string | undefined),
);
