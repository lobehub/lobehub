import { quotaConfirmedKey, type Store } from './action';
import { hashQuotaSourceKey, QUOTA_ACCOUNTS_KEY, quotaDeviceAccountKey } from './projection';

const accounts = (s: Store) => s.quotaAccountsMap[QUOTA_ACCOUNTS_KEY];

const bindings = (agentId?: string | null) => (s: Store) =>
  agentId ? s.quotaBindingsMap[agentId] : undefined;

const deviceAccount = (agentId?: string | null, deviceId?: string | null) => (s: Store) =>
  agentId && deviceId
    ? s.quotaDeviceAccountMap[quotaDeviceAccountKey(agentId, deviceId)]
    : undefined;

const readings = (accountId?: string | null) => (s: Store) =>
  accountId ? s.quotaReadingsMap[accountId] : undefined;

/** The account's last readings request failed (and nothing has answered since). */
const readingsFailed = (accountId?: string | null) => (s: Store) =>
  !!accountId && !!s.quotaReadingsFailed[accountId];

const history = (accountId?: string | null) => (s: Store) =>
  accountId ? s.quotaHistoryMap[accountId] : undefined;

const pools = (s: Store) => s.quotaPoolsMap[QUOTA_ACCOUNTS_KEY];

const poolStatus = (poolId?: string | null) => (s: Store) =>
  poolId ? s.quotaPoolStatusMap[poolId] : undefined;

/** The server answered for the pool list in `scope` during this session. */
const isPoolsConfirmed = (scope: string) => (s: Store) =>
  !!s.quotaConfirmed[quotaConfirmedKey(scope, 'pools', QUOTA_ACCOUNTS_KEY)];

const panel = (sourceKey: string) => (s: Store) => s.quotaPanelMap[hashQuotaSourceKey(sourceKey)];

/** The server answered for the account list in `scope` during this session. */
const isAccountsConfirmed = (scope: string) => (s: Store) =>
  !!s.quotaConfirmed[quotaConfirmedKey(scope, 'accounts', QUOTA_ACCOUNTS_KEY)];

/** The server answered for one agent's bindings in `scope` during this session. */
const isBindingsConfirmed = (scope: string, agentId?: string | null) => (s: Store) =>
  !!agentId && !!s.quotaConfirmed[quotaConfirmedKey(scope, 'bindings', agentId)];

/** The server answered for one agent's account choice on one device in `scope` during this session. */
const isDeviceAccountConfirmed =
  (scope: string, agentId?: string | null, deviceId?: string | null) => (s: Store) =>
    !!agentId &&
    !!deviceId &&
    !!s.quotaConfirmed[
      quotaConfirmedKey(scope, 'deviceAccount', quotaDeviceAccountKey(agentId, deviceId))
    ];

/** The server answered for one account's calendar history in `scope` during this session. */
const isHistoryConfirmed = (scope: string, accountId?: string | null) => (s: Store) =>
  !!accountId && !!s.quotaConfirmed[quotaConfirmedKey(scope, 'history', accountId)];

export const agentQuotaSelectors = {
  accounts,
  bindings,
  deviceAccount,
  history,
  isAccountsConfirmed,
  isBindingsConfirmed,
  isDeviceAccountConfirmed,
  isHistoryConfirmed,
  isPoolsConfirmed,
  panel,
  pools,
  poolStatus,
  readings,
  readingsFailed,
};
