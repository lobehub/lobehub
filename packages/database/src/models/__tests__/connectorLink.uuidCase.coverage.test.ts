// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import { ConnectorModel } from '../connector';
import { ConnectorLinkModel } from '../connectorLink';

const db = await getTestDB();

const userId = 'connector-link-uuid-case-user';
const vault = {
  decrypt: async (s: string) => ({ plaintext: s.replace(/^enc:/, '') }),
  encrypt: async (s: string) => `enc:${s}`,
};
const model = new ConnectorModel(db, userId, undefined, vault);
const links = new ConnectorLinkModel(db, userId, undefined, vault);

const createWithAccount = async (identifier: string, accessToken: string) => {
  const row = await model.create({
    identifier,
    mcpConnectionType: 'http',
    mcpServerUrl: `https://${identifier}.example.com/mcp`,
    name: identifier,
    oidcConfig: { clientId: 'client', scheme: 'dcr' },
    sourceType: 'custom',
    status: 'connected',
  });
  await links.applyAuthorization(row.id, {
    authorizerId: userId,
    credentials: { accessToken, type: 'oauth2' },
    identity: { externalAccountId: `issuer/${identifier}` },
    target: { kind: 'new' },
  });
  return row;
};

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ fullName: 'Casey', id: userId });
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('ConnectorLinkModel.listByConnectorIds · non-canonical ids', () => {
  it('returns the accounts of connectors requested by upper-case uuids under their stored ids', async () => {
    const first = await createWithAccount('uuid-case-first', 'first-token');
    const second = await createWithAccount('uuid-case-second', 'second-token');

    // Postgres matches a uuid in any case, but the requested order is keyed by
    // the string as given, so neither row finds its position.
    const result = await links.listByConnectorIds([
      first.id.toUpperCase(),
      second.id.toUpperCase(),
    ]);

    expect(
      result
        .map((link) => [link.userConnectorId, link.credentials.accessToken, link.authorizedByName])
        .sort(),
    ).toEqual(
      [
        [first.id, 'first-token', 'Casey'],
        [second.id, 'second-token', 'Casey'],
      ].sort(),
    );
  });
});
