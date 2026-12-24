import { siteReviewFromResource } from '@lobechat/const';
import type { HostService } from '@lobechat/proto/oidc';
import type { ServiceImpl } from '@lobechat/proto/server';

import { getOIDCClientAccess } from '@/business/server/oidcClientAccess';
import { getServerDB } from '@/database/core/db-adaptor';
import { UserModel } from '@/database/models/user';
import { isAcceptanceReviewClient } from '@/libs/oidc-provider/acceptanceReview';
import { isOIDCUserBanned } from '@/libs/oidc-provider/access-control';
import { profileOf } from '@/libs/oidc-provider/account';
import { findSiteForOrigin } from '@/server/services/projectReview/sites';

/** What the OIDC service asks this server for: only the product knows its users and sites. */
export const oidcHost: ServiceImpl<typeof HostService> = {
  async authorizeResource({ clientId, resource }) {
    // The service knows every other resource by itself.
    const site = isAcceptanceReviewClient(clientId) ? siteReviewFromResource(resource) : undefined;
    const known = site && (await findSiteForOrigin(await getServerDB(), site.siteId, site.origin));
    return known
      ? { allowed: true }
      : { allowed: false, reason: 'site is not registered for this origin' };
  },

  async checkClientAccess({ accountId, clientId }) {
    const { allowed } = await getOIDCClientAccess({ clientId, userId: accountId });
    return { allowed };
  },

  async resolveAccount({ accountId }) {
    const user = await UserModel.findById(await getServerDB(), accountId);
    if (!user || isOIDCUserBanned(user)) return { active: false };

    const { email, email_verified: emailVerified, name, picture } = profileOf(user);
    return {
      active: true,
      email: email ?? undefined,
      emailVerified,
      name,
      picture: picture ?? undefined,
    };
  },
};
