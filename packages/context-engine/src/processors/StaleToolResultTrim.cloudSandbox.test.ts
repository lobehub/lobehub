import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../types';
import { StaleToolResultTrimProcessor } from './StaleToolResultTrim';

/**
 * Cloud-sandbox scenarios for `StaleToolResultTrimProcessor`.
 *
 * The sibling suite in `__tests__/` is over the 1200-line limit and must not
 * grow, so the sandbox cases live in their own scenario file next to the
 * module (see the `source-layout` skill, §2).
 *
 * Sandbox rows come from `ComputerRuntime`: reads take 1-based inclusive
 * `startLine`/`endLine`, return no `loc`, and a char-capped body carries
 * `truncated: true`.
 */

const createContext = (messages: any[]): PipelineContext => ({
  initialState: { messages: [] },
  isAborted: false,
  messages,
  metadata: {},
});

const toolMessage = (
  identifier: string,
  apiName: string,
  content: string,
  overrides?: Record<string, unknown>,
) => ({
  content,
  id: `tool-${apiName}-${Math.random()}`,
  plugin: { apiName, identifier },
  role: 'tool',
  tool_call_id: `call-${apiName}`,
  ...overrides,
});

const sandboxReadFileResult = (
  path: string,
  content: string,
  state: { endLine?: number; startLine?: number; totalLines?: number; truncated?: boolean } = {},
) =>
  toolMessage('lobe-cloud-sandbox', 'readFile', content, {
    plugin: {
      apiName: 'readFile',
      arguments: JSON.stringify({ path, ...state }),
      identifier: 'lobe-cloud-sandbox',
    },
    pluginState: { path, ...state },
  });

const sandboxWriteFileResult = (path: string) =>
  toolMessage('lobe-cloud-sandbox', 'writeFile', `Successfully wrote to ${path}`, {
    plugin: {
      apiName: 'writeFile',
      arguments: JSON.stringify({ path }),
      identifier: 'lobe-cloud-sandbox',
    },
    pluginState: { path, success: true },
  });

const localWriteFileResult = (path: string) =>
  toolMessage('lobe-local-system', 'writeFile', `Successfully wrote to ${path}`, {
    plugin: {
      apiName: 'writeFile',
      arguments: JSON.stringify({ path }),
      identifier: 'lobe-local-system',
    },
    pluginState: { path, success: true },
  });

const sandboxCommandResult = (apiName: 'executeCode' | 'runCommand', content: string) =>
  toolMessage('lobe-cloud-sandbox', apiName, content, {
    plugin: {
      apiName,
      arguments: JSON.stringify({ command: 'pnpm test' }),
      identifier: 'lobe-cloud-sandbox',
    },
    pluginState: { success: true },
  });

// Tail padding that keeps the trim window away from the messages under test.
const recencyPadding = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    content: `recent ${i}`,
    id: `pad-${i}`,
    role: 'assistant',
    tool_call_id: undefined,
  }));

const createProcessor = () =>
  new StaleToolResultTrimProcessor({ keepRecentMessages: 3, minTotalToolChars: 0 });

describe('StaleToolResultTrimProcessor — cloud sandbox', () => {
  it('trims a sandbox readFile result superseded by a later sandbox write', async () => {
    const messages = [
      sandboxReadFileResult('/workspace/a.py', 'x'.repeat(5000), { endLine: 200, startLine: 1 }),
      sandboxWriteFileResult('/workspace/a.py'),
      ...recencyPadding(3),
    ];

    const result = await createProcessor().process(createContext(messages));

    expect(result.messages[0].content).toBe(
      '[readFile result trimmed: /workspace/a.py — superseded by a later write to this file. Call readFile again if you need the current content.]',
    );
  });

  it('trims a sandbox readFile result covered by a later sandbox re-read', async () => {
    const messages = [
      sandboxReadFileResult('/workspace/a.py', 'x'.repeat(5000), { endLine: 100, startLine: 1 }),
      sandboxReadFileResult('/workspace/a.py', 'y'.repeat(6000), { endLine: 200, startLine: 1 }),
      ...recencyPadding(3),
    ];

    const result = await createProcessor().process(createContext(messages));

    expect(result.messages[0].content).toContain('the same range was read again later');
    expect(result.messages[1].content).toBe('y'.repeat(6000));
  });

  it('normalizes 1-based startLine/endLine: a full-file read is not covered by a 200-line re-read', async () => {
    const messages = [
      // Omitted range = whole file; the delivered window runs to totalLines.
      sandboxReadFileResult('/workspace/big.py', 'x'.repeat(9000), { totalLines: 4000 }),
      sandboxReadFileResult('/workspace/big.py', 'y'.repeat(3000), { endLine: 200, startLine: 1 }),
      ...recencyPadding(3),
    ];

    const result = await createProcessor().process(createContext(messages));

    expect(result.messages[0].content).toBe('x'.repeat(9000));
  });

  it('never lets a char-capped read cover an earlier read', async () => {
    const messages = [
      sandboxReadFileResult('/workspace/c.py', 'x'.repeat(5000), { endLine: 100, startLine: 1 }),
      sandboxReadFileResult('/workspace/c.py', 'y'.repeat(3000), {
        endLine: 3000,
        startLine: 1,
        totalLines: 3000,
        truncated: true,
      }),
      ...recencyPadding(3),
    ];

    const result = await createProcessor().process(createContext(messages));

    expect(result.messages[0].content).toBe('x'.repeat(5000));
  });

  it('does not cross-supersede between desktop and sandbox paths of the same name', async () => {
    const messages = [
      sandboxReadFileResult('/workspace/d.py', 'x'.repeat(5000), { endLine: 200, startLine: 1 }),
      localWriteFileResult('/workspace/d.py'),
      ...recencyPadding(3),
    ];

    const result = await createProcessor().process(createContext(messages));

    expect(result.messages[0].content).toBe('x'.repeat(5000));
  });

  it('trims old sandbox shell and code output with head+tail preservation', async () => {
    const commandOutput = 'h'.repeat(400) + 'm'.repeat(5000) + 't'.repeat(400);
    const codeOutput = 'a'.repeat(300) + 'b'.repeat(4000) + 'c'.repeat(300);
    const messages = [
      sandboxCommandResult('runCommand', commandOutput),
      sandboxCommandResult('executeCode', codeOutput),
      ...recencyPadding(3),
    ];

    const result = await createProcessor().process(createContext(messages));

    expect(result.messages[0].content).toBe(
      `${commandOutput.slice(0, 500)}\n[... trimmed ${commandOutput.length - 1000} chars of old command output ...]\n${commandOutput.slice(-500)}`,
    );
    expect(result.messages[1].content).toContain('chars of old command output');
  });
});
