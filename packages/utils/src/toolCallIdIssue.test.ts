import { describe, expect, it } from 'vitest';

import {
  classifyToolCallId,
  findToolCallIdTooLongError,
  isIndexRowSizeError,
  isToolCallIdTooLongMessage,
  MAX_EXPECTED_TOOL_CALL_ID_LENGTH,
  ToolCallIdTooLongError,
} from './toolCallIdIssue';

const signature = 'CiQB0e2Kb+a/Zm9vYmFyYmF6=='.repeat(200);

describe('classifyToolCallId', () => {
  it('flags an id carrying a LiteLLM-style thought signature', () => {
    expect(classifyToolCallId(`call_1765432100__thought__${signature}`)).toBe(
      'embedded_thought_signature',
    );
    // base64url signatures (other relays copying the separator) count too
    expect(classifyToolCallId('call_abc__thought__Q2lRQjBlMktiLWFfWm05dg')).toBe(
      'embedded_thought_signature',
    );
  });

  it('flags an overlong id without the signature shape only as too long', () => {
    expect(classifyToolCallId(`call_${'x'.repeat(4000)}`)).toBe('too_long');
    expect(classifyToolCallId('a'.repeat(MAX_EXPECTED_TOOL_CALL_ID_LENGTH + 1))).toBe('too_long');
    // a bare separator with nothing after it is not an embedded signature
    expect(classifyToolCallId(`call_1__thought__${' '.repeat(300)}`)).toBe('too_long');
  });

  it('leaves normal provider ids alone', () => {
    for (const id of [
      'toolu_01A09q90qw90lq917835lq9', // Anthropic
      'toolu_vrtx_01A09q90qw90lq917835lq9', // Anthropic on Vertex
      'call_abc123def456ghi789jkl012', // OpenAI Chat
      `fc_${'a'.repeat(48)}`, // OpenAI Responses
      'tooluse_abcDEF123456ghiJKL7890', // Bedrock
      'aB3dE5gH7', // Mistral
      'functions.get_weather:0', // Kimi
      `call_${'a'.repeat(24)}|fc_${'b'.repeat(48)}`, // Codex composite
      'a'.repeat(MAX_EXPECTED_TOOL_CALL_ID_LENGTH),
    ]) {
      expect(classifyToolCallId(id)).toBeUndefined();
    }
    expect(classifyToolCallId(undefined)).toBeUndefined();
    expect(classifyToolCallId('')).toBeUndefined();
  });
});

describe('ToolCallIdTooLongError', () => {
  it('gives gateway advice only for an embedded thought signature', () => {
    const error = new ToolCallIdTooLongError(`call_1__thought__${signature}`);

    expect(error.reason).toBe('embedded_thought_signature');
    expect(error.errorType).toBe('ToolCallIdEmbedsThoughtSignature');
    expect(error.message).toContain('Gemini thought signature');
    expect(error.message).toContain('thought_signature_in_tool_call_id: false');
    expect(error.message).toContain('v1.109.0');
    expect(isToolCallIdTooLongMessage(error.message)).toBe(true);
  });

  it('stays neutral for an id that is only too long', () => {
    const id = `call_${'x'.repeat(4000)}`;
    const error = new ToolCallIdTooLongError(id);

    expect(error.reason).toBe('too_long');
    expect(error.errorType).toBeUndefined();
    expect(error.message).toContain(`${id.length} characters`);
    expect(error.message).not.toMatch(/Gemini|LiteLLM|gateway|thought/i);
    expect(isToolCallIdTooLongMessage(error.message)).toBe(true);
  });

  it('is found through wrapping errors by name', () => {
    const inner = new ToolCallIdTooLongError(`call_1__thought__${signature}`);
    const wrapped = new Error('Failed to ingest', { cause: new Error('outer', { cause: inner }) });

    expect(findToolCallIdTooLongError(wrapped)).toBe(inner);
    expect(findToolCallIdTooLongError(new Error('other'))).toBeUndefined();
    expect(isToolCallIdTooLongMessage('Invalid input')).toBe(false);
  });
});

describe('isIndexRowSizeError', () => {
  const pgError = (code: string, message: string) => Object.assign(new Error(message), { code });

  it('matches both index-entry size failures, also when drizzle wraps them', () => {
    const btree = pgError(
      '54000',
      'index row size 4128 exceeds btree version 4 maximum 2704 for index "message_plugins_tool_call_id_idx"',
    );
    const generic = pgError('54000', 'index row requires 9016 bytes, maximum size is 8191');

    expect(isIndexRowSizeError(btree)).toBe(true);
    expect(isIndexRowSizeError(generic)).toBe(true);
    expect(isIndexRowSizeError(new Error('Failed query: insert …', { cause: btree }))).toBe(true);
  });

  it('ignores other database failures', () => {
    expect(isIndexRowSizeError(pgError('54000', 'tables can have at most 1600 columns'))).toBe(
      false,
    );
    expect(isIndexRowSizeError(pgError('23505', 'duplicate key value'))).toBe(false);
    expect(isIndexRowSizeError(new Error('index row size'))).toBe(false);
    expect(isIndexRowSizeError(undefined)).toBe(false);
  });
});
