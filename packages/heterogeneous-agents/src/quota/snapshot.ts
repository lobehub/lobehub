/**
 * Quota window shared by every provider-quota snapshot. Each harness defines its
 * own snapshot shape in `adapters/<harness>/quota.ts`; the desktop main process
 * (IPC), connected devices (`lh connect` RPC) and the web client all read those
 * pure types, while the Node-only fetch lives in its `quotaSampler.ts`.
 */
export interface HeteroQuotaWindow {
  resetsAt: number | null;
  usedPercent: number;
  windowMinutes: number;
}
