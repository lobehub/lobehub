import { Command } from 'commander';

import { CLI_DISPLAY_NAME, CLI_PRIMARY_BIN, CLI_PRODUCT_NAME } from './constants/identity';
import { cliVersion } from './pkg';

/**
 * The bare `lh` program (name, description, version) before any command is
 * registered. Shared by the full program and the `hetero exec` fast path so
 * both print the same usage and version, while the fast path stays free of
 * the other commands' modules (see `index.ts`).
 */
export const createBaseProgram = () =>
  new Command()
    .name(CLI_PRIMARY_BIN)
    .description(`${CLI_DISPLAY_NAME} - manage and connect to ${CLI_PRODUCT_NAME} services`)
    .version(cliVersion);
