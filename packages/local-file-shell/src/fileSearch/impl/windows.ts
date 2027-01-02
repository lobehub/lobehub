import { type Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import * as os from 'node:os';

import { execa } from 'execa';
import fg from 'fast-glob';

import { createLogger } from '../../logger';
import { type ToolDetector } from '../../toolDetector';
import type { FileResult, GlobFilesParams, GlobFilesResult, SearchFilesParams } from '../../types';
import { BaseFileSearch } from '../base';

const logger = createLogger('fileSearch:windows');

/**
 * Fallback tool type for Windows file search
 * Priority: fd > powershell > fast-glob
 */
type WindowsFallbackTool = 'fast-glob' | 'fd' | 'powershell';
type FastGlobStatsEntry = { path: string; stats: Stats };

/**
 * Quote a value for embedding in a PowerShell single-quoted literal.
 *
 * The impl builds one `-Command` string, so `searchDir` and `keywords` are parsed as
 * PowerShell source, not passed as argv. A `'` in either one closes the literal early
 * and the leftover text is parsed as code — a directory like `C:\Users\o'brien`
 * fails with "The string is missing the terminator".
 */
const toPowerShellLiteral = (value: string): string => value.replaceAll("'", "''");

/**
 * Windows file search implementation
 * Uses fd > PowerShell > fast-glob fallback strategy
 */
export class WindowsSearchServiceImpl extends BaseFileSearch {
  private currentTool: WindowsFallbackTool | null = null;

  constructor(toolDetector?: ToolDetector) {
    super(toolDetector);
  }

  async search(options: SearchFilesParams): Promise<FileResult[]> {
    if (this.currentTool === null) {
      this.currentTool = await this.determineBestTool();
      logger.info(`Using file search tool: ${this.currentTool}`);
    }

    return this.searchWithTool(this.currentTool, options);
  }

  private async determineBestTool(): Promise<WindowsFallbackTool> {
    if (this.toolDetector) {
      const bestTool = await this.toolDetector.getBestTool('file-search');
      if (bestTool && ['fd', 'powershell'].includes(bestTool)) {
        return bestTool as WindowsFallbackTool;
      }
    }

    if (await this.checkToolAvailable('fd')) {
      return 'fd';
    }

    return 'powershell';
  }

  private async checkToolAvailable(tool: string): Promise<boolean> {
    try {
      await execa('where', [tool], { timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }

  private async searchWithTool(
    tool: WindowsFallbackTool,
    options: SearchFilesParams,
  ): Promise<FileResult[]> {
    switch (tool) {
      case 'fd': {
        return this.searchWithFd(options);
      }
      case 'powershell': {
        return this.searchWithPowerShell(options);
      }
      default: {
        return this.searchWithFastGlob(options);
      }
    }
  }

  private async fallbackToNextTool(currentTool: WindowsFallbackTool): Promise<WindowsFallbackTool> {
    const priority: WindowsFallbackTool[] = ['fd', 'powershell', 'fast-glob'];
    const currentIndex = priority.indexOf(currentTool);

    for (let i = currentIndex + 1; i < priority.length; i++) {
      const nextTool = priority[i];
      if (nextTool === 'fast-glob' || nextTool === 'powershell') {
        return nextTool;
      }
      if (await this.checkToolAvailable(nextTool)) {
        return nextTool;
      }
    }

    return 'fast-glob';
  }

  private async searchWithFd(options: SearchFilesParams): Promise<FileResult[]> {
    const searchDir = options.onlyIn || options.directory || os.homedir() || 'C:\\';
    const limit = this.normalizePositiveLimit(options.limit) ?? 30;

    logger.debug('Performing fd search', { keywords: options.keywords, searchDir });

    try {
      const args: string[] = [];

      if (options.keywords) {
        args.push(options.keywords);
      } else {
        args.push('.');
      }

      args.push(searchDir, '--type', 'f', '--hidden', '--ignore-case', '--max-depth', '10');
      args.push(
        '--max-results',
        String(limit),
        '--exclude',
        'node_modules',
        '--exclude',
        '.git',
        '--exclude',
        '*cache*',
      );

      const { stdout, exitCode } = await execa('fd', args, {
        reject: false,
        timeout: 30_000,
      });

      if (exitCode !== 0 && !stdout.trim()) {
        logger.warn(`fd search failed with code ${exitCode}, falling back to next tool`);
        this.currentTool = await this.fallbackToNextTool('fd');
        return this.searchWithTool(this.currentTool, options);
      }

      const files = stdout
        .trim()
        .split('\n')
        .filter((line) => line.trim());

      logger.debug(`fd found ${files.length} files`);

      return this.processFilePaths(files, options, 'fd');
    } catch (error) {
      logger.error('fd search failed:', error);
      this.currentTool = await this.fallbackToNextTool('fd');
      logger.warn(`fd failed, falling back to: ${this.currentTool}`);
      return this.searchWithTool(this.currentTool, options);
    }
  }

  private async searchWithPowerShell(options: SearchFilesParams): Promise<FileResult[]> {
    const searchDir = options.onlyIn || options.directory || os.homedir() || 'C:\\';
    const limit = this.normalizePositiveLimit(options.limit) ?? 30;

    logger.debug('Performing PowerShell search', { keywords: options.keywords, searchDir });

    try {
      const filter = options.keywords ? `*${options.keywords}*` : '*';

      // `-LiteralPath` (not `-Path`): `-Path` resolves the value as a wildcard expression,
      // so a directory named `[v2] builds` matches nothing and the search silently answers
      // "0 files". Both interpolated values are quoted as PowerShell literals because a
      // `'` in either one would end the string early and turn the rest into source.
      // The encoding line is what makes non-ASCII paths usable at all: Windows PowerShell
      // writes stdout in the system ANSI code page (CP936 on a zh-CN box), and the pipe is
      // decoded as UTF-8, so `季度报告.txt` arrives as `���ȱ���.txt`. `stat()` then throws
      // on every path and `processFilePaths` swallows it, which is how a directory full of
      // Chinese-named files answered "no files".
      const psCommand = `
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
        Get-ChildItem -LiteralPath '${toPowerShellLiteral(searchDir)}' -Filter '${toPowerShellLiteral(filter)}' -Recurse -File -Depth 10 -ErrorAction SilentlyContinue |
        Where-Object {
          $_.FullName -notlike '*\\node_modules\\*' -and
          $_.FullName -notlike '*\\.git\\*' -and
          $_.FullName -notlike '*\\AppData\\Local\\Temp\\*' -and
          $_.FullName -notlike '*\\$Recycle.Bin\\*'
        } |
        Select-Object -First ${limit} -ExpandProperty FullName
      `;

      const { stdout, exitCode } = await execa(
        'powershell',
        ['-NoProfile', '-Command', psCommand],
        {
          reject: false,
          timeout: 30_000,
        },
      );

      if (exitCode !== 0 && !stdout.trim()) {
        logger.warn(`PowerShell search failed with code ${exitCode}, falling back to fast-glob`);
        this.currentTool = 'fast-glob';
        return this.searchWithFastGlob(options);
      }

      const files = stdout
        .trim()
        .split('\r\n')
        .filter((line) => line.trim());

      logger.debug(`PowerShell found ${files.length} files`);

      return this.processFilePaths(files, options, 'powershell');
    } catch (error) {
      logger.error('PowerShell search failed:', error);
      this.currentTool = 'fast-glob';
      logger.warn('PowerShell failed, falling back to fast-glob');
      return this.searchWithFastGlob(options);
    }
  }

  private async searchWithFastGlob(options: SearchFilesParams): Promise<FileResult[]> {
    const searchDir = options.onlyIn || options.directory || os.homedir() || 'C:\\';
    const limit = this.normalizePositiveLimit(options.limit) ?? 30;

    logger.debug('Performing fast-glob search', { keywords: options.keywords, searchDir });

    try {
      const pattern = options.keywords
        ? `**/*${this.escapeGlobPattern(options.keywords)}*`
        : '**/*';

      const files = await fg(pattern, {
        absolute: true,
        caseSensitiveMatch: false,
        cwd: searchDir,
        deep: 10,
        // Windows hidden files use attributes, not dot prefix
        dot: false,
        ignore: [
          '**/node_modules/**',
          '**/.git/**',
          '**/AppData/Local/Temp/**',
          '**/AppData/Local/Microsoft/**',
          '**/$Recycle.Bin/**',
          '**/Windows/**',
          '**/Program Files/**',
          '**/Program Files (x86)/**',
        ],
        onlyFiles: true,
        suppressErrors: true,
      });

      logger.debug(`fast-glob found ${files.length} files matching pattern`);

      const limitedFiles = files.slice(0, limit);
      return this.processFilePaths(limitedFiles, options, 'fast-glob');
    } catch (error) {
      logger.error('fast-glob search failed:', error);
      throw new Error(`File search failed: ${(error as Error).message}`, { cause: error });
    }
  }

  async checkSearchServiceStatus(): Promise<boolean> {
    return true;
  }

  async updateSearchIndex(): Promise<boolean> {
    logger.warn('updateSearchIndex is not supported (using fast-glob instead of Windows Search)');
    return false;
  }

  async glob(params: GlobFilesParams): Promise<GlobFilesResult> {
    const missingScope = await this.missingScopeResult(params);
    if (missingScope) {
      logger.warn(`[glob: ${params.pattern}] ${missingScope.error}`);
      return missingScope;
    }

    if (await this.checkToolAvailable('fd')) {
      logger.info('Using glob tool: fd');
      return this.globWithFd(params);
    }

    logger.info('Using glob tool: fast-glob');
    return this.globWithFastGlob(params);
  }

  private async globWithFd(params: GlobFilesParams): Promise<GlobFilesResult> {
    const searchPath = params.scope || params.cwd || os.homedir() || process.cwd();
    const limit = this.normalizePositiveLimit(params.limit);
    const logPrefix = `[glob:fd: ${params.pattern}]`;

    logger.debug(`${logPrefix} Starting fd glob`, { searchPath });

    try {
      const args: string[] = [
        '--glob',
        params.pattern,
        searchPath,
        '--absolute-path',
        '--hidden',
        '--no-ignore',
        '--exclude',
        'node_modules',
        '--exclude',
        '.git',
      ];

      if (limit) {
        args.push('--max-results', String(limit));
      }

      const { stdout, exitCode } = await execa('fd', args, {
        reject: false,
        timeout: 30_000,
      });

      if (exitCode !== 0 && !stdout.trim()) {
        logger.warn(`${logPrefix} fd glob failed with code ${exitCode}, falling back to fast-glob`);
        return this.globWithFastGlob(params);
      }

      // `fd` is a Rust binary and writes `\n` on every platform; splitting on the Windows
      // `\r\n` collapsed the whole listing into one concatenated path, which then failed
      // `stat()` in getFilesWithStats and was reported as a single bogus file.
      const files = stdout
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim());
      const limitedFiles = limit ? files.slice(0, limit) : files;

      const filesWithStats = await this.getFilesWithStats(limitedFiles);
      const sortedFiles = filesWithStats.sort((a, b) => b.mtime - a.mtime).map((f) => f.path);

      logger.info(`${logPrefix} Glob completed`, { fileCount: sortedFiles.length });

      return {
        engine: 'fd',
        files: sortedFiles,
        success: true,
        total_files: sortedFiles.length,
      };
    } catch (error) {
      logger.error(`${logPrefix} fd glob failed:`, error);
      logger.warn(`${logPrefix} Falling back to fast-glob`);
      return this.globWithFastGlob(params);
    }
  }

  private async globWithFastGlob(params: GlobFilesParams): Promise<GlobFilesResult> {
    const searchPath = params.scope || params.cwd || os.homedir() || process.cwd();
    const limit = this.normalizePositiveLimit(params.limit);
    const logPrefix = `[glob:fast-glob: ${params.pattern}]`;

    logger.debug(`${logPrefix} Starting fast-glob`, { searchPath });

    try {
      const options = {
        absolute: true,
        cwd: searchPath,
        // Windows hidden files use attributes, not dot prefix
        dot: false,
        ignore: ['**/node_modules/**', '**/.git/**'],
        onlyFiles: false,
        stats: true,
      };

      const files = limit
        ? await this.collectLimitedFastGlobEntries(params.pattern, options, limit)
        : ((await fg(params.pattern, options)) as unknown as FastGlobStatsEntry[]);

      const sortedFiles = files
        .sort((a, b) => b.stats.mtime.getTime() - a.stats.mtime.getTime())
        .map((f) => f.path);

      logger.info(`${logPrefix} Glob completed`, { fileCount: sortedFiles.length });

      return {
        engine: 'fast-glob',
        files: sortedFiles,
        success: true,
        total_files: sortedFiles.length,
      };
    } catch (error) {
      logger.error(`${logPrefix} Glob failed:`, error);
      return {
        engine: 'fast-glob',
        error: (error as Error).message,
        files: [],
        success: false,
        total_files: 0,
      };
    }
  }

  private async collectLimitedFastGlobEntries(
    pattern: string,
    options: Parameters<typeof fg.stream>[1],
    limit: number,
  ): Promise<FastGlobStatsEntry[]> {
    const entries: FastGlobStatsEntry[] = [];
    const stream = fg.stream(pattern, options);

    for await (const entry of stream as AsyncIterable<FastGlobStatsEntry>) {
      entries.push(entry);
      if (entries.length >= limit) break;
    }

    return entries;
  }

  private async getFilesWithStats(
    files: string[],
  ): Promise<Array<{ mtime: number; path: string }>> {
    const results: Array<{ mtime: number; path: string }> = [];

    for (const filePath of files) {
      try {
        const stats = await stat(filePath);
        results.push({ mtime: stats.mtime.getTime(), path: filePath });
      } catch {
        results.push({ mtime: 0, path: filePath });
      }
    }

    return results;
  }
}
