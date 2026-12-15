import type { Command } from 'commander';

import { registerMarketMcpCommand } from './mcp';

export function registerMarketCommand(program: Command): void {
  const market = program
    .command('market')
    .description('Browse, evaluate, and publish assets in LobeHub Market');

  registerMarketMcpCommand(market);
}
