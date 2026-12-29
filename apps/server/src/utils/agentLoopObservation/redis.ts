import {
  currentObservationScope,
  getAgentLoopObservation,
  getAgentLoopObservers,
} from './registry';

const recordIoOf = (ms: number, bytes: number) =>
  getAgentLoopObservation().recordIo('redis', ms, bytes);

/** Whether anyone hears of a command sent now: a step, or the host for every request. */
const isObserved = () => !!currentObservationScope()?.step || !!getAgentLoopObservers().io;

/** The parts of an ioredis client that are wrapped. */
interface MeasurableRedis {
  multi?: (...args: any[]) => unknown;
  pipeline?: (...args: any[]) => unknown;
  sendCommand: (command: any, stream?: unknown, node?: unknown) => unknown;
}

interface MeasurableCommand {
  args?: unknown[];
  promise?: Promise<unknown>;
}

interface MeasurablePipeline {
  exec: (...args: any[]) => Promise<unknown>;
}

const INSTRUMENTED = Symbol.for('lobehub.agentLoopObservation.redis');

const sizeOf = (value: unknown): number => {
  if (typeof value === 'string') return value.length;
  if (value instanceof Uint8Array) return value.byteLength;
  if (Array.isArray(value)) {
    let total = 0;
    for (const item of value) {
      if (typeof item === 'string') total += item.length;
      else if (item instanceof Uint8Array) total += item.byteLength;
      else if (Array.isArray(item)) total += sizeOf(item);
    }
    return total;
  }
  return 0;
};

/**
 * Times every command an agent step sends on this ioredis client and adds it to the step's current
 * phase as `redis` I/O, with the bytes of string arguments and replies (string lengths, an
 * approximation of the wire size). The host hears of commands outside a step too, when it asks to
 * (`AgentLoopObservers.io`); otherwise such a command costs one `getStore()` lookup.
 *
 * A pipeline or transaction counts once, timed around `exec()`: its commands reach `sendCommand`
 * with a stream argument and are skipped there, so they are not counted again.
 */
export const instrumentRedisClient = <T extends object>(client: T): T => {
  const redis = client as unknown as MeasurableRedis & { [INSTRUMENTED]?: true };
  if (redis[INSTRUMENTED] || typeof redis.sendCommand !== 'function') return client;
  redis[INSTRUMENTED] = true;

  const sendCommand = redis.sendCommand;
  redis.sendCommand = function (this: unknown, command: MeasurableCommand, ...rest: unknown[]) {
    const result = sendCommand.call(this, command, ...rest);
    // A pipeline's commands carry their stream; the pipeline is timed as a whole.
    if (rest[0] !== undefined || !command?.promise || !isObserved()) {
      return result;
    }
    const startedAt = performance.now();
    const sent = sizeOf(command.args);
    command.promise.then(
      (reply) => recordIoOf(performance.now() - startedAt, sent + sizeOf(reply)),
      () => recordIoOf(performance.now() - startedAt, sent),
    );
    return result;
  };

  for (const method of ['pipeline', 'multi'] as const) {
    const create = redis[method];
    if (typeof create !== 'function') continue;
    redis[method] = function (this: unknown, ...args: unknown[]) {
      const pipeline = create.apply(this, args) as MeasurablePipeline;
      if (!pipeline || typeof pipeline.exec !== 'function') return pipeline;
      const exec = pipeline.exec;
      pipeline.exec = function (this: unknown, ...execArgs: unknown[]) {
        if (!isObserved()) return exec.apply(this, execArgs);
        const startedAt = performance.now();
        return exec.apply(this, execArgs).then(
          (replies) => {
            recordIoOf(performance.now() - startedAt, sizeOf(replies));
            return replies;
          },
          (error: unknown) => {
            recordIoOf(performance.now() - startedAt, 0);
            throw error;
          },
        );
      };
      return pipeline;
    };
  }

  return client;
};
