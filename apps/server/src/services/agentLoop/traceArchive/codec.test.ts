// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { zstdCompressSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { digest, parseStep, readSegment, schema, selectStep } from './codec';
import { MemoryObjects } from './fixture.testHelper';
import { TraceManifest } from './manifest';
import { TraceObjectLost } from './storage';

const root = 'agent-traces/v1/tenant/turn/';
const step = (changes: object = {}) => ({
  completedAt: 2,
  executionTimeMs: 1,
  loop: { iterationNo: 1, schema },
  startedAt: 1,
  stepIndex: 0,
  stepType: 'call_llm',
  totalCost: 0,
  totalTokens: 0,
  ...changes,
});
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const store = (objects: MemoryObjects, name: string, value: unknown) => {
  const bytes = encode(value);
  objects.files.set(root + name.replace('*', digest(bytes)), zstdCompressSync(bytes));
  return { bytes, hash: digest(bytes) };
};

describe('secrets in a step', () => {
  const tool = (parameters: object) => ({ function: { name: 'login', parameters } });
  const inPool = (value: unknown) =>
    encode(step({ contextEngine: { pool: { ref: value } }, loop: { iterationNo: 1, schema } }));

  it('lets a tool have parameters that are called like a secret', () => {
    const properties = {
      accessToken: { type: 'string' },
      api_key: { properties: { cookie: { type: 'string' } }, type: 'object' },
      token: { type: 'string' },
    };
    const declared = tool({ properties, type: 'object' });
    expect(() => parseStep(encode(step({ toolCalls: [declared] })))).not.toThrow();
    expect(() => parseStep(inPool([declared]))).not.toThrow();
    // The schema can be a value of its own, down to its properties.
    expect(() => parseStep(inPool(properties))).not.toThrow();
  });

  it.each([
    ['a header', { headers: { Authorization: 'value' } }],
    ['a value under "properties"', { properties: { api_key: 'value' } }],
    ['a provider setting', { provider: { clientSecret: 'value' } }],
  ])('refuses %s', (_, value) => {
    expect(() => parseStep(encode(step(value)))).toThrow('Credentials');
    expect(() => parseStep(inPool(value))).toThrow('Credentials');
  });
});

describe('segments', () => {
  it('reads one that is larger than 8 MiB', async () => {
    const objects = new MemoryObjects();
    const content = randomBytes(9 * 1024 * 1024).toString('base64');
    const { bytes, hash } = store(objects, '*.zst', step({ content }));
    const data = await readSegment(objects, `${root}${hash}.zst`, root);
    const entry = { digest: hash, objectOffset: 0, seq: 1, sizeBytes: bytes.length };
    expect(selectStep(entry as never, data).content).toBe(content);
  });

  it('treats damage as a loss and never leaves the turn', async () => {
    const objects = new MemoryObjects();
    const { hash } = store(objects, '*.zst', step());
    const key = `${root}${hash}.zst`;
    objects.files.set(key, zstdCompressSync(Buffer.from('{}')));
    await expect(readSegment(objects, key, root)).rejects.toThrow(TraceObjectLost);
    objects.files.delete(key);
    await expect(readSegment(objects, key, root)).rejects.toThrow(TraceObjectLost);
    await expect(readSegment(objects, key, 'agent-traces/v1/tenant/other/')).rejects.toThrow(
      'Invalid trace segment',
    );
  });
});

it('lists more model calls than there are steps', async () => {
  const objects = new MemoryObjects();
  const calls = Array.from({ length: 130 }, (_, i) => ({ llmCallId: `call-${i}` }));
  const page = (from: number, to: number) =>
    store(
      objects,
      'directory-*.json.zst',
      Object.fromEntries(calls.slice(from, to).map((call, i) => [from + i + 1, call])),
    ).hash;
  const { hash } = store(objects, 'directory-*.json.zst', {
    archive: { coveredSeq: 2, operationId: 'op', revision: 1 },
    format: 2,
    links: {},
    llmCallCount: calls.length,
    llmCallPages: { 1: page(0, 128), 129: page(128, 130) },
    pages: {},
    versions: {},
  });
  const index = await TraceManifest.open(objects, root, hash, 'op', 1);
  expect(await index.llmCallPage(0, 100)).toEqual({ nextOffset: 100, rows: calls.slice(0, 100) });
  expect(await index.llmCallPage(100, 100)).toEqual({ rows: calls.slice(100) });
});
