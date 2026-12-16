import { describe, expect, it } from 'vitest';

import {
  cpuPercentBetween,
  diskUsageFromStatfs,
  parseCgroupMemoryLimit,
  parseCgroupMemoryUsage,
  parseCgroupV1CpuQuota,
  parseCgroupV2CpuMax,
  parseCgroupV2CpuStat,
  parseMemInfo,
  parseVmStat,
} from './systemSnapshot';

describe('cpuPercentBetween', () => {
  it('is the busy share of elapsed CPU time', () => {
    expect(cpuPercentBetween({ idle: 100, total: 200 }, { idle: 175, total: 300 })).toBe(25);
  });

  it('is null when no CPU time elapsed', () => {
    expect(cpuPercentBetween({ idle: 1, total: 2 }, { idle: 1, total: 2 })).toBeNull();
  });

  it('computes container CPU share from cgroup usage_usec against the cgroup CPU limit', () => {
    // 1 second wall clock on a 6-core quota = 6_000_000 us capacity; 1_500_000 us used = 25%.
    expect(
      cpuPercentBetween(
        { cgroupUsageUs: 1_000_000, cpuLimit: 6, observedAtUs: 10_000_000 },
        { cgroupUsageUs: 2_500_000, cpuLimit: 6, observedAtUs: 11_000_000 },
      ),
    ).toBe(25);
  });

  it('returns null when snapshot kinds differ', () => {
    expect(
      cpuPercentBetween(
        { idle: 10, total: 20 },
        { cgroupUsageUs: 200, cpuLimit: 4, observedAtUs: 1000 },
      ),
    ).toBeNull();
  });
});

describe('cgroup parsers', () => {
  it('parses cgroup v2 cpu.max and ignores max', () => {
    expect(parseCgroupV2CpuMax('600000 100000\n')).toBe(6);
    expect(parseCgroupV2CpuMax('50000 100000\n')).toBe(0.5);
    expect(parseCgroupV2CpuMax('max 100000\n')).toBeUndefined();
  });

  it('parses cgroup v1 cpu quota/period and ignores -1', () => {
    expect(parseCgroupV1CpuQuota('400000\n', '100000\n')).toBe(4);
    expect(parseCgroupV1CpuQuota('-1\n', '100000\n')).toBeUndefined();
  });

  it('parses cgroup v2 cpu.stat usage_usec', () => {
    expect(parseCgroupV2CpuStat('usage_usec 281949705\nuser_usec 182236800\n')).toBe(281_949_705);
    expect(parseCgroupV2CpuStat('nr_periods 10\n')).toBeUndefined();
  });

  it('parses cgroup memory limit only when strictly below host total', () => {
    const hostTotal = 16 * 1024 ** 3;
    expect(parseCgroupMemoryLimit('12884901888\n', hostTotal)).toBe(12 * 1024 ** 3);
    expect(parseCgroupMemoryLimit('max\n', hostTotal)).toBeUndefined();
    expect(parseCgroupMemoryLimit('9223372036854771712\n', hostTotal)).toBeUndefined();
  });

  it('computes cgroup working-set memory minus inactive_file', () => {
    const limit = 12 * 1024 ** 3;
    expect(
      parseCgroupMemoryUsage(limit, '3428814848\n', 'anon 191782912\ninactive_file 2050424832\n'),
    ).toEqual({
      totalBytes: limit,
      usedBytes: 3_428_814_848 - 2_050_424_832,
    });
  });
});

describe('parseVmStat', () => {
  const output = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                             200000.
Pages inactive:                           190000.
Pages speculative:                          5000.
Pages wired down:                         100000.
Pages purgeable:                           20000.
Pages occupied by compressor:              50000.
Anonymous pages:                          150000.
`;

  it('counts app, wired and compressed memory — not file cache', () => {
    expect(parseVmStat(output, 64 * 1024 ** 3)).toBe(
      (150_000 - 20_000 + 100_000 + 50_000) * 16_384,
    );
  });

  it('is undefined for unrecognized output', () => {
    expect(parseVmStat('nope', 1)).toBeUndefined();
  });
});

describe('parseMemInfo', () => {
  it('is total minus available', () => {
    expect(
      parseMemInfo('MemTotal:       1000 kB\nMemFree: 10 kB\nMemAvailable:    250 kB\n'),
    ).toEqual({
      totalBytes: 1000 * 1024,
      usedBytes: 750 * 1024,
    });
  });
});

describe('diskUsageFromStatfs', () => {
  it('matches GNU df usable capacity when bfree is reported (excludes root reserve from used)', () => {
    // 1000 blocks, 300 free (700 written), 250 available to non-root users (50 root-reserved).
    // Usable capacity = 700 + 250 = 950; empty disk reads 0%, full (bavail=0) reads 100%.
    expect(diskUsageFromStatfs({ bavail: 250, bfree: 300, blocks: 1000, bsize: 4096 })).toEqual({
      totalBytes: 950 * 4096,
      usedBytes: 700 * 4096,
    });
  });

  it('falls back to blocks minus bavail when bfree is absent', () => {
    expect(diskUsageFromStatfs({ bavail: 250, blocks: 1000, bsize: 4096 })).toEqual({
      totalBytes: 1000 * 4096,
      usedBytes: 750 * 4096,
    });
  });

  it('is undefined for a volume reporting no size', () => {
    expect(diskUsageFromStatfs({ bavail: 0, bfree: 0, blocks: 0, bsize: 4096 })).toBeUndefined();
  });
});
