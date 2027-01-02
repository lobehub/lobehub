import { eq } from 'drizzle-orm';

import { passkey } from '../schemas';
import type { LobeChatDatabase } from '../type';

/** Reads the passkeys a user signs in with. Better Auth writes them. */
export class PasskeyModel {
  constructor(
    private db: LobeChatDatabase,
    private userId: string,
  ) {}

  /** The oldest first. `rpId` is the domain a passkey is bound to. */
  list = async () =>
    this.db
      .select({ credentialId: passkey.credentialID, name: passkey.name, rpId: passkey.rpId })
      .from(passkey)
      .where(eq(passkey.userId, this.userId))
      .orderBy(passkey.createdAt);
}
