import type { Command } from 'commander';

export function registerInternalBad(program: Command) {
  const worker = program
    .command('tool-worker')
    .description('Internal worker')
    .action(() => {});

  // alint-expect
  worker.helpInformation = () => '';
}
