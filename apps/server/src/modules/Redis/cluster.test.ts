import { describe, expect, it, vi } from 'vitest';

import {
  type ClusterPipelineClient,
  isCrossSlotError,
  pipelineDel,
  pipelineGet,
  type RedisPipelineReplies,
  unwrapRedisReplies,
} from './cluster';

const makeQueue = (exec: () => Promise<RedisPipelineReplies | null>) => {
  const ops: [string, ...unknown[]][] = [];
  const queue = {
    del: (key: string) => {
      ops.push(['del', key]);
      return queue;
    },
    exec,
    get: (key: string) => {
      ops.push(['get', key]);
      return queue;
    },
  };
  return { ops, queue };
};

const makeClient = (pipelineImpl: () => { queue: ReturnType<typeof makeQueue>['queue'] }) => {
  const pipeline = vi.fn(() => pipelineImpl().queue);
  return { pipeline } as unknown as ClusterPipelineClient & {
    pipeline: ReturnType<typeof vi.fn>;
  };
};

describe('redis cluster transport primitives', () => {
  describe('isCrossSlotError', () => {
    it.each([
      ['native CROSSSLOT', new Error("CROSSSLOT Keys in request don't hash to the same slot")],
      ['proxy wording', new Error("ERR 'eval' command keys must in same slot")],
      ['proxy wording with be/the', new Error('ERR keys must be in the same slot')],
      [
        'ioredis ExecAbortError',
        Object.assign(new Error('EXECABORT Transaction discarded because of previous errors.'), {
          previousErrors: [new Error("CROSSSLOT Keys in request don't hash to the same slot")],
        }),
      ],
    ])('matches %s', (_, error) => {
      expect(isCrossSlotError(error)).toBe(true);
    });

    it.each([
      ['non-Error string', 'CROSSSLOT string'],
      ['null', null],
      ['unrelated Error', new Error('ETIMEDOUT')],
      [
        'ExecAbortError without CROSSSLOT',
        Object.assign(new Error('EXECABORT Transaction discarded because of previous errors.'), {
          previousErrors: [new Error('WRONGTYPE')],
        }),
      ],
    ])('does not match %s', (_, value) => {
      expect(isCrossSlotError(value)).toBe(false);
    });
  });

  describe('unwrapRedisReplies', () => {
    it('returns replies when all succeed', () => {
      const replies: RedisPipelineReplies = [
        [null, 'OK'],
        [null, 1],
      ];
      expect(unwrapRedisReplies(replies, 'aborted')).toBe(replies);
    });

    it('throws abortedMessage on null replies', () => {
      expect(() => unwrapRedisReplies(null, 'custom abort')).toThrow('custom abort');
    });

    it('throws the first reply error', () => {
      const first = new Error('first failure');
      expect(() =>
        unwrapRedisReplies(
          [
            [null, 'OK'],
            [first, null],
            [new Error('second failure'), null],
          ],
          'aborted',
        ),
      ).toThrow(first);
    });
  });

  describe('pipelineGet', () => {
    it('short-circuits on empty keys', async () => {
      const client = makeClient(() => makeQueue(async () => []));
      await expect(pipelineGet(client, [])).resolves.toEqual([]);
      expect(client.pipeline).not.toHaveBeenCalled();
    });

    it('returns values and nulls, and surfaces aborts and command errors', async () => {
      const getQueue = makeQueue(async () => [
        [null, 'v1'],
        [null, null],
      ]);
      const client = makeClient(() => getQueue);
      await expect(pipelineGet(client, ['a', 'b'])).resolves.toEqual(['v1', null]);
      expect(getQueue.ops).toEqual([
        ['get', 'a'],
        ['get', 'b'],
      ]);

      client.pipeline.mockReturnValueOnce(makeQueue(async () => null).queue);
      await expect(pipelineGet(client, ['a'])).rejects.toThrow('Redis pipeline GET was aborted');

      client.pipeline.mockReturnValueOnce(makeQueue(async () => [[new Error('boom'), null]]).queue);
      await expect(pipelineGet(client, ['a'])).rejects.toThrow('boom');
    });
  });

  describe('pipelineDel', () => {
    it('short-circuits on empty keys', async () => {
      const client = makeClient(() => makeQueue(async () => []));
      await pipelineDel(client, []);
      expect(client.pipeline).not.toHaveBeenCalled();
    });

    it('deletes keys individually and surfaces aborts and command errors', async () => {
      const delQueue = makeQueue(async () => [
        [null, 1],
        [null, 0],
      ]);
      const client = makeClient(() => delQueue);
      await pipelineDel(client, ['k1', 'k2']);
      expect(delQueue.ops).toEqual([
        ['del', 'k1'],
        ['del', 'k2'],
      ]);

      client.pipeline.mockReturnValueOnce(makeQueue(async () => null).queue);
      await expect(pipelineDel(client, ['k1'])).rejects.toThrow('Redis pipeline DEL was aborted');

      client.pipeline.mockReturnValueOnce(
        makeQueue(async () => [[new Error('del boom'), null]]).queue,
      );
      await expect(pipelineDel(client, ['k1'])).rejects.toThrow('del boom');
    });
  });
});
