import type { Command } from 'commander';

import { registerMarketGithubCommand } from './github';
import { registerMarketMcpCommand } from './mcp';

export function registerMarketCommand(program: Command): void {
  const market = program
    .command('market')
    .description('Manage your owned assets and publisher settings in LobeHub Market');

  registerMarketMcpCommand(market);
  registerMarketGithubCommand(market);
}
