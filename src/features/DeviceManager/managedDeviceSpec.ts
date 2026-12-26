import type { ManagedDeviceSpec } from '@lobechat/types';

const formatSpecNumber = (value: number): string => {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};

export interface ManagedDeviceSpecFormatters {
  formatCores: (count: string) => string;
  formatGiB: (count: string) => string;
}

/**
 * Compact hardware spec summary for a managed cloud device card
 * (e.g. `2 核 · 4 GiB · 20 GiB` or `2 vCPU · 4 GiB · 20 GiB`).
 */
export const formatManagedDeviceSpec = (
  spec: ManagedDeviceSpec | undefined,
  { formatCores, formatGiB }: ManagedDeviceSpecFormatters,
): string | undefined => {
  if (!spec) return undefined;

  const parts: string[] = [];
  if (typeof spec.cpuCores === 'number' && spec.cpuCores > 0) {
    parts.push(formatCores(formatSpecNumber(spec.cpuCores)));
  }
  if (typeof spec.memoryGiB === 'number' && spec.memoryGiB > 0) {
    parts.push(formatGiB(formatSpecNumber(spec.memoryGiB)));
  }
  if (typeof spec.storageGiB === 'number' && spec.storageGiB > 0) {
    parts.push(formatGiB(formatSpecNumber(spec.storageGiB)));
  }

  return parts.length > 0 ? parts.join(' · ') : undefined;
};
