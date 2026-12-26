import type { UserItem } from '@lobechat/database/schemas';

type Profile = Pick<
  UserItem,
  'avatar' | 'email' | 'emailVerifiedAt' | 'firstName' | 'fullName' | 'lastName' | 'username'
>;

/** What a client may learn about a user, as OpenID Connect claims. */
export const profileOf = (user: Profile) => ({
  email: user.email,
  email_verified: !!user.emailVerifiedAt,
  name: user.fullName || user.username || `${user.firstName || ''} ${user.lastName || ''}`.trim(),
  picture: user.avatar,
});
