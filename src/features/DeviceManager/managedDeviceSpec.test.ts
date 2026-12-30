import { describe, expect, it } from 'vitest';

import { formatManagedDeviceSpec } from './managedDeviceSpec';

const zhFormatters = {
  formatCores: (count: string) => `${count} 核`,
  formatGiB: (count: string) => `${count} GiB`,
};

describe('formatManagedDeviceSpec', () => {
  it('formats full CPU, memory, and storage specs', () => {
    expect(
      formatManagedDeviceSpec({ cpuCores: 2, memoryGiB: 4, storageGiB: 20 }, zhFormatters),
    ).toBe('2 核 · 4 GiB · 20 GiB');
  });

  it('omits missing or non-positive values and trims trailing .0', () => {
    expect(
      formatManagedDeviceSpec({ cpuCores: 2.5, memoryGiB: 4, storageGiB: 0 }, zhFormatters),
    ).toBe('2.5 核 · 4 GiB');
  });

  it('returns undefined when spec is missing or empty', () => {
    expect(formatManagedDeviceSpec(undefined, zhFormatters)).toBeUndefined();
    expect(formatManagedDeviceSpec({}, zhFormatters)).toBeUndefined();
  });
});
