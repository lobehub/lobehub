/**
 * Compile-time check that the device pool row types declared in `@lobechat/types`
 * (`packages/types/src/agentDevicePool.ts`) are identical to these tables. The rest of the code
 * base imports those declared types; this file is the only place that infers from the schema.
 * A mismatch fails `type-check`.
 */
import type { DevicePool, DevicePoolMember } from '@lobechat/types';

import type { agentDevicePoolMembers, agentDevicePools } from './agentDevicePool';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

export type AgentDevicePoolRowTypesMatchSchema = [
  Assert<Equal<DevicePool, typeof agentDevicePools.$inferSelect>>,
  Assert<Equal<DevicePoolMember, typeof agentDevicePoolMembers.$inferSelect>>,
];
