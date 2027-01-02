import { access, open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { openReadonlySqlite } from './sqlite';
import {
  type LocalAgentCategory,
  type LocalWrappedAgentRecord,
  type LocalWrappedStorySignal,
  type LocalWrappedUploadPayload,
  WRAPPED_DEFAULT_YEAR,
  WRAPPED_LOCAL_SCHEMA_VERSION,
} from './types';

const SKIP_DIR_NAMES = new Set([
  '.git',
  'bin',
  'cache',
  'cli',
  'DawnGraphiteCache',
  'downloads',
  'entry',
  'GPUCache',
  'node_modules',
  'pi-acp',
  'relocations',
  'server',
  'update-cache',
  'vendor_imports',
]);

interface HarnessSpec {
  binName: string;
  brandKey: string;
  category: LocalAgentCategory;
  defaultModel: string;
  dirs: string[];
  extraBins?: (home: string) => string[];
  id: string;
  name: string;
}

const GENERIC_HARNESSES: readonly HarnessSpec[] = [
  {
    binName: 'grok',
    brandKey: 'Grok',
    category: 'cli',
    defaultModel: 'Grok 4 Code',
    dirs: ['.grok'],
    extraBins: (h) => [path.join(h, '.grok/bin/grok')],
    id: 'local_grok',
    name: 'Grok CLI',
  },
  {
    binName: 'droid',
    brandKey: 'Droid',
    category: 'cli',
    defaultModel: 'Claude Sonnet 4.6',
    dirs: ['.factory', '.droid'],
    id: 'local_droid',
    name: 'Factory Droid',
  },
  {
    binName: 'pi',
    brandKey: 'Pi',
    category: 'cli',
    defaultModel: 'Claude Sonnet 4.6',
    dirs: ['.pi'],
    id: 'local_pi',
    name: 'Pi Agent',
  },
  {
    binName: 'qoder',
    brandKey: 'Qoder',
    category: 'cli',
    defaultModel: 'Qwen3-Coder',
    dirs: ['.qoder'],
    extraBins: (h) => [path.join(h, '.qoder/entry/qoder')],
    id: 'local_qoder',
    name: 'Qoder',
  },
  {
    binName: 'trae',
    brandKey: 'Trae',
    category: 'ide',
    defaultModel: 'Doubao / Claude',
    dirs: ['.trae', 'Library/Application Support/Trae'],
    extraBins: () => ['/Applications/Trae.app'],
    id: 'local_trae',
    name: 'Trae',
  },
  {
    binName: 'kimi',
    brandKey: 'Kimi',
    category: 'cli',
    defaultModel: 'Kimi K2',
    dirs: ['.kimi-code', '.kimi'],
    extraBins: (h) => [path.join(h, '.kimi-code/bin/kimi')],
    id: 'local_kimi',
    name: 'Kimi Code',
  },
  {
    binName: 'cursor',
    brandKey: 'Cursor',
    category: 'ide',
    defaultModel: 'Claude Sonnet 4.5',
    dirs: ['.cursor', 'Library/Application Support/Cursor/User/workspaceStorage'],
    extraBins: () => ['/Applications/Cursor.app'],
    id: 'local_cursor',
    name: 'Cursor',
  },
  {
    binName: 'windsurf',
    brandKey: 'Windsurf',
    category: 'ide',
    defaultModel: 'SWE-1 / Claude',
    dirs: ['.codeium/windsurf', 'Library/Application Support/Windsurf'],
    extraBins: () => ['/Applications/Windsurf.app'],
    id: 'local_windsurf',
    name: 'Windsurf',
  },
  {
    binName: 'codebuddy',
    brandKey: 'CodeBuddy',
    category: 'cli',
    defaultModel: 'DeepSeek-V3',
    dirs: ['.codebuddy'],
    id: 'local_codebuddy',
    name: 'CodeBuddy',
  },
  {
    binName: 'amp',
    brandKey: 'Amp',
    category: 'cli',
    defaultModel: 'Claude Sonnet 4.5',
    dirs: ['.config/amp', '.amp'],
    extraBins: (h) => [path.join(h, '.amp/bin/amp')],
    id: 'local_amp',
    name: 'Amp',
  },
  {
    binName: 'openclaw',
    brandKey: 'OpenClaw',
    category: 'cli',
    defaultModel: 'OpenClaw Runtime',
    dirs: ['.openclaw'],
    id: 'local_openclaw',
    name: 'OpenClaw',
  },
  {
    binName: 'hermes',
    brandKey: 'HermesAgent',
    category: 'cli',
    defaultModel: 'Hermes Runtime',
    dirs: ['.hermes', '.config/hermes'],
    id: 'local_hermes',
    name: 'Hermes',
  },
  {
    binName: 'copilot',
    brandKey: 'GithubCopilot',
    category: 'cli',
    defaultModel: 'GitHub Copilot',
    dirs: ['.config/github-copilot'],
    id: 'local_copilot',
    name: 'GitHub Copilot',
  },
  {
    binName: 'goose',
    brandKey: 'Goose',
    category: 'cli',
    defaultModel: 'Goose Runtime',
    dirs: ['.config/goose', '.goose'],
    id: 'local_goose',
    name: 'Goose',
  },
];

interface FileEntry {
  mtimeMs: number;
  path: string;
  size: number;
}

interface WalkSummary {
  bytes: number;
  dates: Set<string>;
  files: number;
  firstMs: number;
  jsonlBytes: number;
  jsonlFiles: number;
  lastMs: number;
  nightCount: number;
  sessionFiles: FileEntry[];
  subagentBytes: number;
  subagentFiles: number;
  windowBytes: number;
}

const existsAsync = async (target: string): Promise<boolean> => {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
};

const findBinaryAsync = async (
  name: string,
  home: string,
  extraPaths: string[] = [],
): Promise<boolean> => {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    ...pathDirs.map((dir) => path.join(dir, name)),
    path.join(home, '.local/bin', name),
    path.join(home, `.${name}/bin`, name),
    ...extraPaths,
  ];
  for (const candidate of candidates) {
    if (await existsAsync(candidate)) return true;
  }
  return false;
};

const toDateStrInTz = (ms: number, timezone: string): string => {
  try {
    return new Date(ms).toLocaleDateString('sv-SE', { timeZone: timezone });
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
};

const toHourMinInTz = (ms: number, timezone: string): { hour: number; minOfDay: number } => {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      hour12: false,
      minute: '2-digit',
      timeZone: timezone,
    }).formatToParts(new Date(ms));
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return { hour, minOfDay: hour * 60 + minute };
  } catch {
    const dt = new Date(ms);
    return { hour: dt.getUTCHours(), minOfDay: dt.getUTCHours() * 60 + dt.getUTCMinutes() };
  }
};

const dateToWeekIndex = (year: number, dateStr: string): number => {
  const startMs = Date.UTC(year, 0, 1);
  const targetMs = Date.parse(`${dateStr}T00:00:00.000Z`);
  if (Number.isNaN(targetMs)) return 0;
  return Math.max(0, Math.min(51, Math.floor((targetMs - startMs) / (7 * 86_400_000))));
};

const parseSessionTimestamp = (
  filePath: string,
  fallbackMtimeMs: number,
  year: number,
  yearStartMs: number,
): number => {
  const regex = new RegExp(`(${year})-(\\d{2})-(\\d{2})T(\\d{2})[-:](\\d{2})`);
  const match = regex.exec(filePath);
  if (match) {
    const [, y, mo, d, hh, mm] = match;
    const parsed = Date.parse(`${y}-${mo}-${d}T${hh}:${mm}:00Z`);
    if (!Number.isNaN(parsed) && parsed >= yearStartMs) return parsed;
  }
  return fallbackMtimeMs;
};

/**
 * Metadata-only head/tail model & numeric cache-token sniffer for local JSONL traces.
 * Never reads or retains prompt/code/message bodies — only matches strict model slug and numeric cache counters.
 */
const sniffJsonlModelAndCache = async (
  filePath: string,
  fileSize: number,
): Promise<{ cachedTokens: number; model: string | null }> => {
  let handle;
  try {
    handle = await open(filePath, 'r');
    const headLen = Math.min(3072, fileSize);
    const headBuf = Buffer.allocUnsafe(headLen);
    await handle.read(headBuf, 0, headLen, 0);
    const headStr = headBuf.toString('utf8');

    let model: string | null = null;
    const modelMatch = /"model"\s*:\s*"([\w.:/-]{3,56})"/.exec(headStr);
    if (modelMatch?.[1] && !modelMatch[1].startsWith('http')) {
      model = modelMatch[1];
    }

    const cacheRegex =
      /"(?:cached_input_tokens|cache_read_input_tokens|cachedInput|cached_tokens)"\s*:\s*(\d+)/g;

    let cachedTokens = 0;
    const headCacheMatches = [...headStr.matchAll(cacheRegex)];
    if (headCacheMatches.length > 0) {
      cachedTokens = Math.max(...headCacheMatches.map((m) => Number(m[1] ?? 0) || 0));
    }

    if (fileSize > headLen) {
      const tailLen = Math.min(4096, fileSize);
      const tailBuf = Buffer.allocUnsafe(tailLen);
      await handle.read(tailBuf, 0, tailLen, Math.max(0, fileSize - tailLen));
      const tailStr = tailBuf.toString('utf8');
      const cacheMatches = [...tailStr.matchAll(cacheRegex)];
      if (cacheMatches.length > 0) {
        cachedTokens = Math.max(cachedTokens, ...cacheMatches.map((m) => Number(m[1] ?? 0) || 0));
      }
      if (!model) {
        const tailModel = /"model"\s*:\s*"([\w.:/-]{3,56})"/.exec(tailStr);
        if (tailModel?.[1] && !tailModel[1].startsWith('http')) {
          model = tailModel[1];
        }
      }
    }

    return { cachedTokens, model };
  } catch {
    return { cachedTokens: 0, model: null };
  } finally {
    await handle?.close().catch(() => {});
  }
};

const emptyWalk = (): WalkSummary => ({
  bytes: 0,
  dates: new Set<string>(),
  files: 0,
  firstMs: Infinity,
  jsonlBytes: 0,
  jsonlFiles: 0,
  lastMs: 0,
  nightCount: 0,
  sessionFiles: [],
  subagentBytes: 0,
  subagentFiles: 0,
  windowBytes: 0,
});

const mergeWalks = (...walks: WalkSummary[]): WalkSummary => {
  const out = emptyWalk();
  for (const w of walks) {
    out.files += w.files;
    out.bytes += w.bytes;
    out.windowBytes += w.windowBytes;
    out.jsonlFiles += w.jsonlFiles;
    out.jsonlBytes += w.jsonlBytes;
    out.subagentFiles += w.subagentFiles;
    out.subagentBytes += w.subagentBytes;
    out.nightCount += w.nightCount;
    if (w.firstMs < out.firstMs) out.firstMs = w.firstMs;
    if (w.lastMs > out.lastMs) out.lastMs = w.lastMs;
    for (const d of w.dates) out.dates.add(d);
    for (const f of w.sessionFiles) {
      if (out.sessionFiles.length < 2000) out.sessionFiles.push(f);
    }
  }
  return out;
};

const walkDirAsync = async (
  dir: string,
  opts: {
    inSubagentsDir?: boolean;
    maxDepth: number;
    timezone: string;
    yearEndMs: number;
    yearStartMs: number;
  },
  depth = 0,
): Promise<WalkSummary> => {
  const acc = emptyWalk();
  if (depth > opts.maxDepth) return acc;

  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return acc;
  }

  for (const name of entries) {
    if (SKIP_DIR_NAMES.has(name)) continue;
    const full = path.join(dir, name);
    try {
      const st = await stat(full);
      if (st.isDirectory()) {
        const sub = await walkDirAsync(
          full,
          { ...opts, inSubagentsDir: opts.inSubagentsDir || name === 'subagents' },
          depth + 1,
        );
        acc.files += sub.files;
        acc.bytes += sub.bytes;
        acc.windowBytes += sub.windowBytes;
        acc.jsonlFiles += sub.jsonlFiles;
        acc.jsonlBytes += sub.jsonlBytes;
        acc.subagentFiles += sub.subagentFiles;
        acc.subagentBytes += sub.subagentBytes;
        acc.nightCount += sub.nightCount;
        if (sub.firstMs < acc.firstMs) acc.firstMs = sub.firstMs;
        if (sub.lastMs > acc.lastMs) acc.lastMs = sub.lastMs;
        for (const d of sub.dates) acc.dates.add(d);
        for (const f of sub.sessionFiles) {
          if (acc.sessionFiles.length < 2000) acc.sessionFiles.push(f);
        }
      } else if (st.isFile()) {
        acc.files += 1;
        acc.bytes += st.size;
        const isJsonl = name.endsWith('.jsonl') || name.endsWith('.jsonl.zst');
        const isSubagent = Boolean(opts.inSubagentsDir);
        const inWindow = st.mtimeMs >= opts.yearStartMs && st.mtimeMs < opts.yearEndMs;
        if (inWindow) {
          acc.windowBytes += st.size;
          if (isJsonl) {
            if (isSubagent) {
              acc.subagentFiles += 1;
              acc.subagentBytes += st.size;
            } else {
              acc.jsonlFiles += 1;
              acc.jsonlBytes += st.size;
            }
          }
        }
        if (inWindow && !isSubagent && (isJsonl || depth <= 2)) {
          if (st.mtimeMs < acc.firstMs) acc.firstMs = st.mtimeMs;
          if (st.mtimeMs > acc.lastMs) acc.lastMs = st.mtimeMs;
          acc.dates.add(toDateStrInTz(st.mtimeMs, opts.timezone));
          const { hour } = toHourMinInTz(st.mtimeMs, opts.timezone);
          if (hour >= 0 && hour <= 4) acc.nightCount += 1;
        }
        if (
          inWindow &&
          !isSubagent &&
          st.size > 0 &&
          acc.sessionFiles.length < 2000 &&
          (isJsonl || name.endsWith('.zst') || name.endsWith('.json'))
        ) {
          acc.sessionFiles.push({ mtimeMs: st.mtimeMs, path: full, size: st.size });
        }
      }
    } catch {
      // Skip unreadable files or broken symlinks.
    }
  }

  return acc;
};

const buildStorySignalFromFiles = async (params: {
  agentId: string;
  defaultModel: string;
  files: FileEntry[];
  timezone: string;
  topTools?: { calls: number; name: string }[];
  totalTokens: number;
  year: number;
  yearStartMs: number;
}): Promise<LocalWrappedStorySignal> => {
  const {
    agentId,
    defaultModel,
    files,
    timezone,
    topTools = [],
    totalTokens,
    year,
    yearStartMs,
  } = params;

  const modelMap = new Map<string, number>();
  const dailyMap = new Map<
    string,
    { byModel: Map<string, number>; tokens: number; turns: number }
  >();
  const weeklyMap = new Map<number, Map<string, number>>();
  const hourlyTokens = Array.from({ length: 24 }, () => 0);
  const midnightDates = new Set<string>();
  let latestDawnMin = -1;

  const sortedFiles = [...files].sort(
    (a, b) =>
      parseSessionTimestamp(a.path, a.mtimeMs, year, yearStartMs) -
      parseSessionTimestamp(b.path, b.mtimeMs, year, yearStartMs),
  );

  const plainJsonl = sortedFiles.filter((f) => f.path.endsWith('.jsonl'));
  const sniffStride = Math.max(1, Math.ceil(plainJsonl.length / 240));
  let plainIdx = 0;
  let sniffedCacheSum = 0;
  let sniffedTokensBase = 0;
  let lastModel = defaultModel;

  for (const f of sortedFiles) {
    const evMs = parseSessionTimestamp(f.path, f.mtimeMs, year, yearStartMs);
    const isCompressed = f.path.endsWith('.zst');
    const effectiveBytes = isCompressed ? f.size * 4.2 : f.size;
    const estToks = Math.max(1500, Math.round((effectiveBytes / 1_048_576) * 260_000));

    let model = lastModel;
    if (f.path.endsWith('.jsonl')) {
      if (plainIdx % sniffStride === 0) {
        const sniffed = await sniffJsonlModelAndCache(f.path, f.size);
        if (sniffed.model) {
          model = sniffed.model;
          lastModel = model;
        }
        if (sniffed.cachedTokens > 0) {
          sniffedCacheSum += sniffed.cachedTokens;
          sniffedTokensBase += estToks;
        }
      }
      plainIdx += 1;
    }

    modelMap.set(model, (modelMap.get(model) ?? 0) + estToks);

    const dStr = toDateStrInTz(evMs, timezone);
    if (dStr.startsWith(`${year}-`)) {
      let dayRec = dailyMap.get(dStr);
      if (!dayRec) {
        dayRec = { byModel: new Map(), tokens: 0, turns: 0 };
        dailyMap.set(dStr, dayRec);
      }
      dayRec.tokens += estToks;
      dayRec.turns += 1;
      dayRec.byModel.set(model, (dayRec.byModel.get(model) ?? 0) + estToks);

      const wk = dateToWeekIndex(year, dStr);
      if (!weeklyMap.has(wk)) weeklyMap.set(wk, new Map());
      const wm = weeklyMap.get(wk)!;
      wm.set(model, (wm.get(model) ?? 0) + estToks);
    }

    const { hour, minOfDay } = toHourMinInTz(evMs, timezone);
    hourlyTokens[hour] += estToks;
    if (hour >= 0 && hour <= 4) {
      midnightDates.add(dStr);
      if (minOfDay > latestDawnMin) latestDawnMin = minOfDay;
    }
  }

  let cachedInputTokens = 0;
  if (sniffedCacheSum > 0 && sniffedTokensBase > 0) {
    const ratio = Math.min(0.88, Math.max(0.45, sniffedCacheSum / Math.max(1, sniffedTokensBase)));
    cachedInputTokens = Math.round(Math.max(sniffedCacheSum, totalTokens * ratio));
  }

  const daily = [...dailyMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(0, 366)
    .map(([date, info]) => {
      const topModel =
        [...info.byModel.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? defaultModel;
      return { date, model: topModel.slice(0, 64), tokens: info.tokens, turns: info.turns };
    });

  const weekly = [...weeklyMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([weekIndex, wm]) => ({
      models: [...wm.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([model, weight]) => ({ model: model.slice(0, 64), weight })),
      weekIndex,
    }));

  const models = [...modelMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([model, weight]) => ({ model: model.slice(0, 64), weight }));

  const latestDawnTime =
    latestDawnMin >= 0
      ? `${String(Math.floor(latestDawnMin / 60)).padStart(2, '0')}:${String(latestDawnMin % 60).padStart(2, '0')}`
      : null;

  return {
    agentId,
    cachedInputTokens,
    daily,
    hourlyTokens,
    latestDawnTime,
    maxStepsSingleRun: 0,
    midnightNights: midnightDates.size,
    models,
    topTools: topTools.slice(0, 8),
    weekly,
  };
};

export interface ScanLocalAgentsOptions {
  handle?: string;
  homeDir?: string;
  includeStories?: boolean;
  timezone?: string;
  year?: number;
}

const getSqliteTimestampFilter = (
  db: NonNullable<Awaited<ReturnType<typeof openReadonlySqlite>>>,
  table: string,
  yearStartMs: number,
  yearEndMs: number,
): { params: number[]; where: string } => {
  const cols = db.all<{ name: string }>(`PRAGMA table_info(${table})`);
  const colNames = new Set(cols.map((c) => c.name));
  const tsCol = ['created_at', 'time_created', 'timestamp', 'updated_at', 'time_updated'].find(
    (name) => colNames.has(name),
  );
  if (!tsCol) return { params: [], where: '' };

  const sample = db.get<{ v: unknown }>(
    `SELECT ${tsCol} AS v FROM ${table} WHERE ${tsCol} IS NOT NULL LIMIT 1`,
  );
  if (typeof sample?.v === 'number') {
    // Distinguish Unix seconds (~1.7e9) from milliseconds (~1.7e12).
    const isSeconds = sample.v > 1e8 && sample.v < 1e11;
    const start = isSeconds ? Math.floor(yearStartMs / 1000) : yearStartMs;
    const end = isSeconds ? Math.floor(yearEndMs / 1000) : yearEndMs;
    return { params: [start, end], where: ` WHERE ${tsCol} >= ? AND ${tsCol} < ?` };
  }
  if (typeof sample?.v === 'string') {
    const startIso = new Date(yearStartMs).toISOString();
    const endIso = new Date(yearEndMs).toISOString();
    return {
      params: [] as number[],
      where: ` WHERE ${tsCol} >= '${startIso}' AND ${tsCol} < '${endIso}'`,
    };
  }
  return { params: [], where: '' };
};

const zonedStartOfYearMs = (year: number, timezone: string): number => {
  const naiveUtc = Date.UTC(year, 0, 1, 0, 0, 0);
  const getOffsetMs = (atMs: number): number => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        day: '2-digit',
        hour: '2-digit',
        hourCycle: 'h23',
        minute: '2-digit',
        month: '2-digit',
        second: '2-digit',
        timeZone: timezone,
        year: 'numeric',
      }).formatToParts(new Date(atMs));
      const num = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
      const asUtc = Date.UTC(
        num('year'),
        num('month') - 1,
        num('day'),
        num('hour'),
        num('minute'),
        num('second'),
      );
      return asUtc - atMs;
    } catch {
      return 0;
    }
  };
  const guess = naiveUtc - getOffsetMs(naiveUtc);
  return naiveUtc - getOffsetMs(guess);
};

/**
 * Privacy-safe, metadata-only scanner for locally installed AI coding & desktop agents.
 * Never reads or uploads prompt text, code snippets, conversation bodies, or secrets.
 */
export const scanLocalAgents = async (
  options: ScanLocalAgentsOptions = {},
): Promise<LocalWrappedUploadPayload> => {
  const home = options.homeDir || os.homedir();
  const year = options.year ?? WRAPPED_DEFAULT_YEAR;
  const timezone = options.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const includeStories = options.includeStories ?? true;
  // Derive annual boundaries in the requested timezone so counts and timelines match.
  const yearStartMs = zonedStartOfYearMs(year, timezone);
  const yearEndMs = zonedStartOfYearMs(year + 1, timezone);
  const walkOpts = { maxDepth: 3, timezone, yearEndMs, yearStartMs };

  const agents: LocalWrappedAgentRecord[] = [];
  const stories: LocalWrappedStorySignal[] = [];

  // 1. OpenAI Codex CLI (~/.codex)
  {
    const root = path.join(home, '.codex');
    const [hasBin, hasRoot] = await Promise.all([
      findBinaryAsync('codex', home),
      existsAsync(root),
    ]);
    if (hasBin || hasRoot) {
      const [s1, s2] = await Promise.all([
        walkDirAsync(path.join(root, 'sessions'), { ...walkOpts, maxDepth: 4 }),
        walkDirAsync(path.join(root, 'archived_sessions'), { ...walkOpts, maxDepth: 2 }),
      ]);
      const w = mergeWalks(s1, s2);
      let sessions = w.jsonlFiles;
      let userTurns = 0;
      let toolCalls = 0;
      let subagents = 0;
      const topTools: { calls: number; name: string }[] = [];

      const histDbPath = path.join(root, 'thread_history_1.sqlite');
      if (await existsAsync(histDbPath)) {
        const db = await openReadonlySqlite(histDbPath);
        if (db) {
          try {
            const projFilter = getSqliteTimestampFilter(
              db,
              'thread_history_projection_state',
              yearStartMs,
              yearEndMs,
            );
            const projCnt = db.get<{ c: number }>(
              `SELECT COUNT(*) AS c FROM thread_history_projection_state${projFilter.where}`,
              ...projFilter.params,
            );
            if (projCnt?.c) sessions = Math.max(sessions, Number(projCnt.c));
            const itemFilter = getSqliteTimestampFilter(db, 'thread_items', yearStartMs, yearEndMs);
            const itemRows = db.all<{ c: number; item_type: string }>(
              `SELECT item_type, COUNT(*) AS c FROM thread_items${itemFilter.where} GROUP BY item_type`,
              ...itemFilter.params,
            );
            const labelMap: Record<string, string> = {
              collabAgentToolCall: 'subagent',
              commandExecution: 'shell_exec',
              fileChange: 'apply_patch',
              mcpToolCall: 'mcp_tool',
              webSearch: 'web_search',
            };
            for (const row of itemRows) {
              const cnt = Number(row.c) || 0;
              if (row.item_type === 'userMessage') userTurns += cnt;
              else if (
                row.item_type === 'commandExecution' ||
                row.item_type === 'mcpToolCall' ||
                row.item_type === 'collabAgentToolCall' ||
                row.item_type === 'fileChange'
              ) {
                toolCalls += cnt;
              } else if (row.item_type === 'subAgentActivity') {
                subagents += cnt;
              }
              if (labelMap[row.item_type]) {
                topTools.push({ calls: cnt, name: labelMap[row.item_type] });
              }
            }
            topTools.sort((a, b) => b.calls - a.calls);
            if (userTurns === 0) {
              const turnFilter = getSqliteTimestampFilter(
                db,
                'thread_turns',
                yearStartMs,
                yearEndMs,
              );
              const turnCnt = db.get<{ c: number }>(
                `SELECT COUNT(*) AS c FROM thread_turns${turnFilter.where}`,
                ...turnFilter.params,
              );
              userTurns = Number(turnCnt?.c ?? 0);
            }
          } catch {
            // Fall back to filesystem estimates when schema differs.
          } finally {
            db.close();
          }
        }
      }

      if (userTurns === 0 && sessions > 0) userTurns = sessions * 3;
      const estimatedTokens = Math.round((w.jsonlBytes / 1_048_576) * 260_000);

      agents.push({
        activeDays: w.dates.size,
        brandKey: 'Codex',
        category: 'cli',
        configUnits: 12,
        dataBytes: w.bytes,
        dataPathLabel: '~/.codex',
        displayName: 'Codex',
        estimatedTokens,
        firstActiveAt: w.firstMs < Infinity ? new Date(w.firstMs).toISOString() : null,
        hasBinary: hasBin,
        id: 'local_codex',
        lastActiveAt: w.lastMs > 0 ? new Date(w.lastMs).toISOString() : null,
        lateNightSessions: w.nightCount,
        sessions,
        subagentRuns: subagents,
        toolCalls,
        userTurns,
      });

      if (includeStories && sessions > 0) {
        stories.push(
          await buildStorySignalFromFiles({
            agentId: 'local_codex',
            defaultModel: 'GPT-5.3 Codex',
            files: w.sessionFiles,
            timezone,
            topTools,
            totalTokens: estimatedTokens,
            year,
            yearStartMs,
          }),
        );
      }
    }
  }

  // 2. Antigravity (~/.gemini/antigravity/brain & ~/.gemini/antigravity-cli/brain)
  {
    const brainDirs = [
      path.join(home, '.gemini/antigravity/brain'),
      path.join(home, '.gemini/antigravity-cli/brain'),
    ];
    const [hasBin, has0, has1] = await Promise.all([
      findBinaryAsync('agy', home, ['/Applications/Antigravity.app']),
      existsAsync(brainDirs[0]),
      existsAsync(brainDirs[1]),
    ]);
    if (hasBin || has0 || has1) {
      const dates = new Set<string>();
      const sessionFiles: FileEntry[] = [];
      let sessions = 0;
      let transcriptBytes = 0;
      let firstMs = Infinity;
      let lastMs = 0;
      let nightCount = 0;

      for (const brainDir of brainDirs) {
        let uuids: string[];
        try {
          uuids = await readdir(brainDir);
        } catch {
          continue;
        }
        for (const uuid of uuids) {
          const convDir = path.join(brainDir, uuid);
          try {
            const st = await stat(convDir);
            if (!st.isDirectory()) continue;
            const tPath = path.join(convDir, '.system_generated/logs/transcript.jsonl');
            let mtime = st.mtimeMs;
            let bytes = 0;
            try {
              const tst = await stat(tPath);
              bytes += tst.size;
              mtime = Math.max(mtime, tst.mtimeMs);
              if (mtime >= yearStartMs && mtime < yearEndMs && sessionFiles.length < 1200) {
                sessionFiles.push({ mtimeMs: mtime, path: tPath, size: tst.size });
              }
            } catch {
              // No compact transcript yet.
            }
            if (mtime >= yearStartMs && mtime < yearEndMs) {
              sessions += 1;
              transcriptBytes += bytes;
              if (mtime < firstMs) firstMs = mtime;
              if (mtime > lastMs) lastMs = mtime;
              dates.add(toDateStrInTz(mtime, timezone));
              const { hour } = toHourMinInTz(mtime, timezone);
              if (hour >= 0 && hour <= 4) nightCount += 1;
            }
          } catch {
            // Skip unreadable directory.
          }
        }
      }

      const estTurns =
        sessions > 0 ? Math.max(sessions * 4, Math.round(transcriptBytes / 45_000)) : 0;
      const estTools = Math.round(estTurns * 6.5);
      const estimatedTokens = Math.round((transcriptBytes / 1_048_576) * 320_000);

      agents.push({
        activeDays: dates.size,
        brandKey: 'Antigravity',
        category: 'cli',
        configUnits: 15,
        dataBytes: transcriptBytes,
        dataPathLabel: '~/.gemini/antigravity',
        displayName: 'Antigravity',
        estimatedTokens,
        firstActiveAt: firstMs < Infinity ? new Date(firstMs).toISOString() : null,
        hasBinary: hasBin,
        id: 'local_antigravity',
        lastActiveAt: lastMs > 0 ? new Date(lastMs).toISOString() : null,
        lateNightSessions: nightCount,
        sessions,
        subagentRuns: Math.round(sessions * 0.8),
        toolCalls: estTools,
        userTurns: estTurns,
      });

      if (includeStories && sessions > 0) {
        stories.push(
          await buildStorySignalFromFiles({
            agentId: 'local_antigravity',
            defaultModel: 'Gemini 3.1 Pro',
            files: sessionFiles,
            timezone,
            totalTokens: estimatedTokens,
            year,
            yearStartMs,
          }),
        );
      }
    }
  }

  // 3. Claude Code (~/.claude)
  {
    const root = path.join(home, '.claude');
    const [hasBin, hasRoot] = await Promise.all([
      findBinaryAsync('claude', home),
      existsAsync(root),
    ]);
    if (hasBin || hasRoot) {
      const [w1, w2] = await Promise.all([
        walkDirAsync(path.join(root, 'projects'), walkOpts),
        walkDirAsync(path.join(root, 'sessions'), { ...walkOpts, maxDepth: 2 }),
      ]);
      const w = mergeWalks(w1, w2);
      let skillUnits = 0;
      for (const sub of ['skills', 'plugins', 'agents']) {
        try {
          const items = await readdir(path.join(root, sub));
          skillUnits += items.filter((x) => !x.startsWith('.')).length;
        } catch {
          // Optional dir.
        }
      }

      const sessions = w.jsonlFiles;
      const subagentRuns = w.subagentFiles;
      const userTurns =
        sessions > 0 ? Math.max(sessions * 3, Math.round(w.jsonlBytes / 28_000)) : 0;
      const toolCalls = sessions > 0 ? Math.round(userTurns * 4.5) : 0;
      const estimatedTokens = Math.round(((w.jsonlBytes + w.subagentBytes) / 1_048_576) * 280_000);

      agents.push({
        activeDays: w.dates.size,
        brandKey: 'ClaudeCode',
        category: 'cli',
        configUnits: skillUnits + 2,
        dataBytes: w.bytes,
        dataPathLabel: '~/.claude',
        displayName: 'Claude Code',
        estimatedTokens,
        firstActiveAt: w.firstMs < Infinity ? new Date(w.firstMs).toISOString() : null,
        hasBinary: hasBin,
        id: 'local_claude_code',
        lastActiveAt: w.lastMs > 0 ? new Date(w.lastMs).toISOString() : null,
        lateNightSessions: w.nightCount,
        sessions,
        subagentRuns,
        toolCalls,
        userTurns,
      });

      if (includeStories && sessions > 0) {
        stories.push(
          await buildStorySignalFromFiles({
            agentId: 'local_claude_code',
            defaultModel: 'Claude Opus 4.6',
            files: w.sessionFiles,
            timezone,
            totalTokens: estimatedTokens,
            year,
            yearStartMs,
          }),
        );
      }
    }
  }

  // 4. OpenCode (~/.local/share/opencode/opencode.db + ~/.opencode)
  {
    const dataRoot = path.join(home, '.local/share/opencode');
    const cfgRoot = path.join(home, '.opencode');
    const [hasBin, hasData, hasCfg] = await Promise.all([
      findBinaryAsync('opencode', home, [path.join(home, '.opencode/bin/opencode')]),
      existsAsync(dataRoot),
      existsAsync(cfgRoot),
    ]);
    if (hasBin || hasData || hasCfg) {
      const w = await walkDirAsync(dataRoot, { ...walkOpts, maxDepth: 2 });
      let sessions = 0;
      let msgs = 0;
      let parts = 0;
      let projects = 0;

      const dbPath = path.join(dataRoot, 'opencode.db');
      if (await existsAsync(dbPath)) {
        const db = await openReadonlySqlite(dbPath);
        if (db) {
          try {
            const countTable = (tbl: string, filterByYear = true) => {
              const f = filterByYear
                ? getSqliteTimestampFilter(db, tbl, yearStartMs, yearEndMs)
                : { params: [], where: '' };
              return Number(
                db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${tbl}${f.where}`, ...f.params)
                  ?.c ?? 0,
              );
            };
            sessions = countTable('session', true);
            msgs = countTable('message', true);
            parts = countTable('part', true);
            projects = countTable('project', false);
          } catch {
            // Optional schema variation.
          } finally {
            db.close();
          }
        }
      }

      const userTurns = Math.max(sessions, Math.round(msgs * 0.32));
      const estimatedTokens = sessions > 0 ? Math.round((w.windowBytes / 1_048_576) * 140_000) : 0;

      agents.push({
        activeDays: Math.max(w.dates.size, sessions > 0 ? 1 : 0),
        brandKey: 'OpenCode',
        category: 'cli',
        configUnits: projects,
        dataBytes: w.bytes,
        dataPathLabel: '~/.local/share/opencode',
        displayName: 'OpenCode',
        estimatedTokens,
        firstActiveAt: w.firstMs < Infinity ? new Date(w.firstMs).toISOString() : null,
        hasBinary: hasBin,
        id: 'local_opencode',
        lastActiveAt: w.lastMs > 0 ? new Date(w.lastMs).toISOString() : null,
        lateNightSessions: w.nightCount,
        sessions,
        subagentRuns: 0,
        toolCalls: parts,
        userTurns,
      });

      if (includeStories && sessions > 0) {
        stories.push(
          await buildStorySignalFromFiles({
            agentId: 'local_opencode',
            defaultModel: 'Claude Sonnet 4.5',
            files: w.sessionFiles,
            timezone,
            totalTokens: estimatedTokens,
            year,
            yearStartMs,
          }),
        );
      }
    }
  }

  // 5. Generic scanners for all other popular Coding / IDE / Desktop Agents
  for (const h of GENERIC_HARNESSES) {
    const hasBin = await findBinaryAsync(h.binName, home, h.extraBins?.(home) ?? []);
    const existingDirs: string[] = [];
    for (const rel of h.dirs) {
      const full = path.join(home, rel);
      if (await existsAsync(full)) existingDirs.push(full);
    }
    if (!hasBin && existingDirs.length === 0) continue;

    const walks = await Promise.all(existingDirs.map((d) => walkDirAsync(d, walkOpts)));
    const w = mergeWalks(...walks);
    const effectiveMb = w.windowBytes / 1_048_576;
    const sessions =
      w.jsonlFiles > 0
        ? w.jsonlFiles
        : effectiveMb >= 5
          ? Math.max(w.dates.size, Math.round(effectiveMb * 0.8))
          : effectiveMb >= 0.5
            ? Math.max(1, Math.round(w.dates.size * 0.8))
            : 0;
    const userTurns =
      sessions > 0
        ? Math.max(sessions * 2, Math.round((w.jsonlBytes || w.windowBytes * 0.35) / 36_000))
        : 0;
    const toolCalls = sessions > 0 ? Math.round(userTurns * 3.8) : 0;
    const estimatedTokens = sessions > 0 ? Math.round(effectiveMb * 190_000) : 0;

    const dataPathLabel = existingDirs[0] ? existingDirs[0].replace(home, '~') : `~/${h.dirs[0]}`;

    agents.push({
      activeDays: sessions > 0 ? Math.max(1, w.dates.size) : 0,
      brandKey: h.brandKey,
      category: h.category,
      configUnits: Math.min(20, Math.max(1, Math.round(w.files / 40))),
      dataBytes: w.bytes,
      dataPathLabel: dataPathLabel.slice(0, 80),
      displayName: h.name,
      estimatedTokens,
      firstActiveAt: w.firstMs < Infinity ? new Date(w.firstMs).toISOString() : null,
      hasBinary: hasBin,
      id: h.id,
      lastActiveAt: w.lastMs > 0 ? new Date(w.lastMs).toISOString() : null,
      lateNightSessions: sessions > 0 ? w.nightCount : 0,
      sessions,
      subagentRuns: 0,
      toolCalls,
      userTurns,
    });

    if (includeStories && sessions > 0 && w.sessionFiles.length > 0) {
      stories.push(
        await buildStorySignalFromFiles({
          agentId: h.id,
          defaultModel: h.defaultModel,
          files: w.sessionFiles,
          timezone,
          totalTokens: estimatedTokens,
          year,
          yearStartMs,
        }),
      );
    }
  }

  let handleLabel = options.handle?.trim();
  if (!handleLabel) {
    try {
      handleLabel = os.userInfo().username || 'local-dev';
    } catch {
      handleLabel = 'local-dev';
    }
  }

  return {
    agents,
    handleLabel: handleLabel.slice(0, 64),
    platform: `${process.platform}-${process.arch}`,
    scannedAt: new Date().toISOString(),
    schemaVersion: WRAPPED_LOCAL_SCHEMA_VERSION,
    ...(includeStories && stories.length > 0 ? { stories } : {}),
    timezone,
    year,
  };
};
