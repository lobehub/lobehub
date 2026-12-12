/**
 * Compile-time check that the account pool row types declared in `@lobechat/types`
 * (`packages/types/src/agentQuota.ts`) are identical to these tables. The rest of the code base
 * imports those declared types; this file is the only place that infers from the schema.
 * A mismatch fails `type-check`.
 */
import type { AccountPool, AccountPoolMember } from '@lobechat/types';

import type { agentAccountPoolMembers, agentAccountPools } from './agentQuota';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

export type AgentAccountPoolRowTypesMatchSchema = [
  Assert<Equal<AccountPool, typeof agentAccountPools.$inferSelect>>,
  Assert<Equal<AccountPoolMember, typeof agentAccountPoolMembers.$inferSelect>>,
];
