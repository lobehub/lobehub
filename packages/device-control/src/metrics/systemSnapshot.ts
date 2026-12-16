import { execFile } from 'node:child_process';
import { readFile, statfs } from 'node:fs/promises';
import os from 'node:os';
import { performance } from 'node:perf_hooks';

export type CpuTimes =
  | {
      idle: number;
      total: number;
    }
  | {
      /** Monotonic container CPU time from cgroup `cpu.stat` (`usage_usec`). */
      cgroupUsageUs: number;
      /** Effective fractional CPU quota (e.g. `6` for `600000 100000`). */
      cpuLimit: number;
      /** Monotonic timestamp in microseconds (`performance.now() * 1000`). */
      observedAtUs: number;
    };

export interface DiskUsage {
  totalBytes: number;
  usedBytes: number;
}

export interface MemoryUsage {
  totalBytes: number;
  usedBytes: number;
}

/** Parse cgroup v2 `cpu.max` (`"<quota> <period>"`) into fractional cores, or undefined when unbounded (`max`). */
export const parseCgroupV2CpuMax = (content: string): number | undefined => {
  const [rawQuota, rawPeriod] = content.trim().split(/\s+/);
  if (!rawQuota || rawQuota === 'max' || !rawPeriod) return undefined;
  const quota = Number(rawQuota);
  const period = Number(rawPeriod);
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) {
    return undefined;
  }
  return quota / period;
};

/** Parse cgroup v1 `cpu.cfs_quota_us` and `cpu.cfs_period_us` into fractional cores, or undefined when unbounded (`-1`). */
export const parseCgroupV1CpuQuota = (
  quotaContent: string,
  periodContent: string,
): number | undefined => {
  const quota = Number(quotaContent.trim());
  const period = Number(periodContent.trim());
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) {
    return undefined;
  }
  return quota / period;
};

/** Parse `usage_usec` from cgroup v2 `cpu.stat`. */
export const parseCgroupV2CpuStat = (content: string): number | undefined => {
  const match = /^usage_usec\s+(\d+)/m.exec(content);
  if (!match) return undefined;
  const usageUs = Number(match[1]);
  return Number.isFinite(usageUs) && usageUs >= 0 ? usageUs : undefined;
};

/**
 * Parse a cgroup memory limit (`memory.max` or `memory.limit_in_bytes`).
 * Ignores `"max"` and limits at or above `hostTotalBytes` (such as cgroup v1's
 * `~2^63` sentinel when no container limit is set).
 */
export const parseCgroupMemoryLimit = (
  content: string,
  hostTotalBytes: number,
): number | undefined => {
  const trimmed = content.trim();
  if (!trimmed || trimmed === 'max') return undefined;
  const limit = Number(trimmed);
  if (!Number.isFinite(limit) || limit <= 0 || limit >= hostTotalBytes) return undefined;
  return limit;
};

/**
 * Compute container working-set memory (`current - inactive_file`) against a
 * cgroup limit, matching Kubernetes / Docker stats so reclaimable page cache
 * does not make a container look full.
 */
export const parseCgroupMemoryUsage = (
  limitBytes: number,
  currentContent: string,
  statContent?: string,
): MemoryUsage | undefined => {
  const current = Number(currentContent.trim());
  if (!Number.isFinite(current) || current < 0) return undefined;
  const inactiveMatch =
    statContent &&
    (/^total_inactive_file\s+(\d+)/m.exec(statContent) ??
      /^inactive_file\s+(\d+)/m.exec(statContent));
  const inactiveFile = inactiveMatch ? Number(inactiveMatch[1]) : 0;
  const usedBytes = Math.min(limitBytes, Math.max(0, current - inactiveFile));
  return { totalBytes: limitBytes, usedBytes };
};

const readText = (filePath: string) => readFile(filePath, 'utf8').catch(() => undefined);

/**
 * Effective fractional CPU limit for this process on Linux cgroup v2/v1,
 * capped by the visible host/VM core count. Undefined when unbounded or non-Linux.
 */
export const readCgroupCpuLimit = async (): Promise<number | undefined> => {
  if (process.platform !== 'linux') return undefined;
  const hostCores = Math.max(1, os.cpus().length);

  const v2 = await readText('/sys/fs/cgroup/cpu.max');
  const v2Limit = v2 ? parseCgroupV2CpuMax(v2) : undefined;
  if (v2Limit !== undefined) return Math.min(hostCores, v2Limit);

  const [v1Quota, v1Period] = await Promise.all([
    readText('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'),
    readText('/sys/fs/cgroup/cpu/cpu.cfs_period_us'),
  ]);
  const v1Limit = v1Quota && v1Period ? parseCgroupV1CpuQuota(v1Quota, v1Period) : undefined;
  return v1Limit !== undefined ? Math.min(hostCores, v1Limit) : undefined;
};

/** Integer core count exposed to metrics/UI: cgroup quota on Linux containers, else `os.cpus().length`. */
export const readCpuCount = async (): Promise<number> => {
  const limit = await readCgroupCpuLimit();
  if (limit !== undefined) return Math.max(1, Math.ceil(limit));
  return Math.max(1, os.cpus().length);
};

/** Summed across cores, so two readings give the busy share of the whole machine. */
export const readCpuTimes = (): { idle: number; total: number } => {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const { idle: cpuIdle, irq, nice, sys, user } = cpu.times;
    idle += cpuIdle;
    total += cpuIdle + irq + nice + sys + user;
  }
  return { idle, total };
};

/**
 * Container-aware CPU reading: uses cgroup v2 `cpu.stat` against the cgroup
 * CPU quota when constrained on Linux, falling back to host `os.cpus()`.
 */
export const readCpuSnapshot = async (): Promise<CpuTimes> => {
  const cpuLimit = await readCgroupCpuLimit();
  if (cpuLimit !== undefined) {
    const stat = await readText('/sys/fs/cgroup/cpu.stat');
    const cgroupUsageUs = stat ? parseCgroupV2CpuStat(stat) : undefined;
    if (cgroupUsageUs !== undefined) {
      return {
        cgroupUsageUs,
        cpuLimit,
        observedAtUs: Math.round(performance.now() * 1000),
      };
    }
  }
  return readCpuTimes();
};

/** Busy share of all available cores between two readings, 0–100; null when no time elapsed. */
export const cpuPercentBetween = (prev: CpuTimes, next: CpuTimes): number | null => {
  if ('cgroupUsageUs' in prev && 'cgroupUsageUs' in next) {
    const elapsedUs = next.observedAtUs - prev.observedAtUs;
    const deltaUsageUs = next.cgroupUsageUs - prev.cgroupUsageUs;
    if (elapsedUs <= 0 || next.cpuLimit <= 0 || deltaUsageUs < 0) return null;
    return Math.min(100, Math.max(0, (deltaUsageUs / (elapsedUs * next.cpuLimit)) * 100));
  }
  if ('idle' in prev && 'idle' in next) {
    const total = next.total - prev.total;
    if (total <= 0) return null;
    const busy = total - (next.idle - prev.idle);
    return Math.min(100, Math.max(0, (busy / total) * 100));
  }
  return null;
};

/**
 * `vm_stat` output → bytes in use the way Activity Monitor counts "Memory
 * Used" (app + wired + compressed). `os.freemem()` on macOS reports only
 * truly free pages, so file cache would read as used and every Mac would
 * look nearly full.
 */
export const parseVmStat = (output: string, totalBytes: number): number | undefined => {
  const pageSize = Number(/page size of (\d+) bytes/.exec(output)?.[1]);
  if (!pageSize) return undefined;
  const pages = (label: string) => {
    const match = new RegExp(`^${label}:\\s+(\\d+)`, 'm').exec(output);
    return match ? Number(match[1]) : 0;
  };
  const used =
    (pages('Anonymous pages') -
      pages('Pages purgeable') +
      pages('Pages wired down') +
      pages('Pages occupied by compressor')) *
    pageSize;
  return Math.min(totalBytes, Math.max(0, used));
};

/** `/proc/meminfo` → total minus MemAvailable (what `free` calls used + non-reclaimable). */
export const parseMemInfo = (content: string): MemoryUsage | undefined => {
  const kb = (label: string) => {
    const match = new RegExp(`^${label}:\\s+(\\d+) kB`, 'm').exec(content);
    return match ? Number(match[1]) * 1024 : undefined;
  };
  const total = kb('MemTotal');
  const available = kb('MemAvailable');
  if (total === undefined || available === undefined) return undefined;
  return { totalBytes: total, usedBytes: Math.max(0, total - available) };
};

const runVmStat = () =>
  new Promise<string>((resolve, reject) => {
    execFile('vm_stat', { timeout: 5000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });

const readLinuxCgroupMemory = async (hostTotalBytes: number): Promise<MemoryUsage | undefined> => {
  const v2Max = await readText('/sys/fs/cgroup/memory.max');
  const v2Limit = v2Max ? parseCgroupMemoryLimit(v2Max, hostTotalBytes) : undefined;
  if (v2Limit !== undefined) {
    const [current, stat] = await Promise.all([
      readText('/sys/fs/cgroup/memory.current'),
      readText('/sys/fs/cgroup/memory.stat'),
    ]);
    if (current) return parseCgroupMemoryUsage(v2Limit, current, stat);
  }

  const v1Max = await readText('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  const v1Limit = v1Max ? parseCgroupMemoryLimit(v1Max, hostTotalBytes) : undefined;
  if (v1Limit !== undefined) {
    const [current, stat] = await Promise.all([
      readText('/sys/fs/cgroup/memory/memory.usage_in_bytes'),
      readText('/sys/fs/cgroup/memory/memory.stat'),
    ]);
    if (current) return parseCgroupMemoryUsage(v1Limit, current, stat);
  }

  return undefined;
};

export const readMemoryUsage = async (): Promise<MemoryUsage> => {
  const totalBytes = os.totalmem();
  const fallback = { totalBytes, usedBytes: Math.max(0, totalBytes - os.freemem()) };
  try {
    if (process.platform === 'darwin') {
      const used = parseVmStat(await runVmStat(), totalBytes);
      return used === undefined ? fallback : { totalBytes, usedBytes: used };
    }
    if (process.platform === 'linux') {
      const cgroup = await readLinuxCgroupMemory(totalBytes);
      if (cgroup) return cgroup;
      return parseMemInfo(await readFile('/proc/meminfo', 'utf8')) ?? fallback;
    }
  } catch {
    // Fall through to the portable reading.
  }
  return fallback;
};

/** 1 / 5 / 15 minute load averages; Windows has none (Node reports zeros). */
export const readLoadAverage = (): [number, number, number] | null => {
  if (process.platform === 'win32') return null;
  const [load1, load5, load15] = os.loadavg();
  return [load1, load5, load15];
};

/**
 * `statfs` reading → the volume's usable size and bytes already written,
 * matching GNU `df`'s `Use%` formula (`used / (used + bavail)`):
 * - an empty ext4 volume starts at 0% instead of counting the 5% root reserve as used;
 * - the reading still hits 100% the instant `bavail` reaches 0 (user can no longer write);
 * - on APFS where `bfree === bavail`, `used + bavail === blocks` as before.
 */
export const diskUsageFromStatfs = (stats: {
  bavail: number;
  bfree?: number;
  blocks: number;
  bsize: number;
}): DiskUsage | undefined => {
  if (!(stats.blocks > 0) || !(stats.bsize > 0)) return undefined;
  if (stats.bfree !== undefined) {
    const usedBlocks = Math.max(0, stats.blocks - stats.bfree);
    const usableBlocks = Math.min(stats.blocks, usedBlocks + Math.max(0, stats.bavail));
    const totalBytes = usableBlocks * stats.bsize;
    if (!(totalBytes > 0)) return undefined;
    const usedBytes = Math.min(totalBytes, usedBlocks * stats.bsize);
    return { totalBytes, usedBytes };
  }
  const totalBytes = stats.blocks * stats.bsize;
  const usedBytes = Math.min(totalBytes, Math.max(0, (stats.blocks - stats.bavail) * stats.bsize));
  return { totalBytes, usedBytes };
};

/** The volume holding the home directory — where agents' working directories usually live. */
export const readDiskUsage = async (dir = os.homedir()): Promise<DiskUsage | undefined> => {
  try {
    return diskUsageFromStatfs(await statfs(dir));
  } catch {
    return undefined;
  }
};
