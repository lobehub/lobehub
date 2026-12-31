import { hydrateJwtFromFile } from './auth/envJwt';
import { createBaseProgram } from './programBase';
import { dropOwnCompileCacheEnv } from './utils/compileCache';

hydrateJwtFromFile();
// Read at process start already; keep it from reaching the agent (see its docs).
dropOwnCompileCacheEnv();

/**
 * Every dispatched agent run starts a fresh `lh hetero exec` process, so its
 * start-up is on the critical path of a user's message. Loading the whole
 * command tree for it cost ~0.18 s of the 0.2 s start (the bundle is one
 * file, but a module only runs when something imports it): the other ~60
 * commands are never used by that process, so build a program holding just
 * this one. The exact argv shape is what `spawnHeteroAgentRun` produces; any
 * other invocation takes the full program, unchanged.
 */
const isHeteroExec = process.argv[2] === 'hetero' && process.argv[3] === 'exec';
const isHeteroInspect =
  process.argv[2] === 'hetero' &&
  (process.argv[3] === 'detect' || process.argv[3] === 'scan' || process.argv[3] === 'models');
const isDeviceCmd = process.argv[2] === 'device';

const loadProgram = async () => {
  if (isHeteroExec) {
    const program = createBaseProgram();
    (await import('./commands/hetero')).registerHeteroCommand(program);
    return program;
  }
  if (isHeteroInspect) {
    const program = createBaseProgram();
    (await import('./commands/hetero/inspect')).registerHeteroInspectCommand(program);
    return program;
  }
  if (isDeviceCmd) {
    const program = createBaseProgram();
    (await import('./commands/device')).registerDeviceCommand(program);
    return program;
  }
  return (await import('./program')).createProgram();
};

void loadProgram()
  .then((program) => program.parseAsync(process.argv, { from: 'node' }))
  .catch(async (error: unknown) => {
    const [{ describeScopedNotFound }, { reportDaemonStartupError }, { formatError }, { log }] =
      await Promise.all([
        import('./api/workspace'),
        import('./daemon/manager'),
        import('./utils/error'),
        import('./utils/logger'),
      ]);
    const hint = describeScopedNotFound(error);
    const message = hint ? `${formatError(error)}. ${hint}` : formatError(error);
    await reportDaemonStartupError(message);
    log.error(message);
    process.exit(1);
  });
