import { type Command, InvalidArgumentError, Option } from 'commander';

import { outputJson } from '../../utils/format';

export interface MarketOutputOptions {
  json?: boolean | string;
  output?: 'json' | 'text';
}

const parseLegacyOutputFormat = (value: string): 'json' | 'text' => {
  if (value === 'json' || value === 'text') return value;
  throw new InvalidArgumentError(`Invalid --output "${value}". Expected "text" or "json".`);
};

/**
 * Attach `lh`'s standard `--json [fields]` flag plus a hidden `--output <text|json>`
 * compatibility flag so scripts and agent skills migrating from `lhm` continue
 * working without cluttering `--help`.
 */
export const addMarketOutputOptions = <T extends Command>(
  command: T,
  description = 'Output JSON, optionally specify fields (comma-separated)',
): T =>
  command
    .option('--json [fields]', description)
    .addOption(
      new Option('--output <format>', 'Legacy output format (text|json)')
        .argParser(parseLegacyOutputFormat)
        .hideHelp(),
    );

export const isMarketJsonOutput = (options: MarketOutputOptions): boolean =>
  options.json !== undefined || options.output === 'json';

/**
 * Emit JSON for a single object or list payload, honoring `--json <fields>`.
 */
export const emitMarketJson = (data: unknown, options: MarketOutputOptions): void => {
  const fields = typeof options.json === 'string' ? options.json : undefined;
  outputJson(data, fields);
};

/**
 * Emit JSON for a paginated `{ items, currentPage, pageSize, totalCount, ... }`
 * Market response:
 * - Bare `--json` or `--output json` emits the full paginated envelope (100%
 *   compatible with `lhm ... --output json`).
 * - `--json field1,field2` projects fields over `result.items` so `lh`-style
 *   field selection works naturally on list subcommands.
 */
export const emitPaginatedMarketJson = <T extends { items: unknown[] }>(
  result: T,
  options: MarketOutputOptions,
): void => {
  if (typeof options.json === 'string' && options.json.trim()) {
    outputJson(result.items, options.json);
    return;
  }
  outputJson(result);
};
