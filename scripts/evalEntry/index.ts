/**
 * `/app/eval.cjs` of the Docker image: LobeHub for one evaluation, without anything set up beforehand.
 *
 *   serve    start LobeHub with fresh secrets, one account and its API key (needs DATABASE_URL)
 *   health   exit 0 once LobeHub can take a run
 *   run      ask the question given on stdin as JSON (`RunRequest`) and wait until the agent is done
 *   result   print how that run ended and its trajectory, as JSON; works while it is still going
 *   sandbox  hand the commands of LobeHub's sandbox to the caller over stdio
 *
 * `serve` is the container; the others are run in it with `docker exec`.
 */
import { text } from 'node:stream/consumers';

import { result, run } from './run';
import { sandbox } from './sandbox';
import { serve } from './serve';
import { readState } from './state';

const commands: Record<string, () => unknown> = {
  health: readState,
  result: async () => process.stdout.write(`${JSON.stringify(await result())}\n`),
  run: async () => run(JSON.parse(await text(process.stdin))),
  sandbox: () => sandbox(process.stdin, process.stdout),
  serve,
};

const main = async () => {
  const name = process.argv[2] ?? 'serve';
  const command = Object.hasOwn(commands, name) && commands[name];
  if (!command) throw new Error(`Unknown command "${name}": ${Object.keys(commands).join(', ')}.`);
  await command();
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
