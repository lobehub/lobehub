import { type ChatTopic, type UIChatMessage } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { LOADING_FLAT } from '@/const/message';

import { generateFullExport } from './generateFullExport';

describe('generateFullExport', () => {
  const mockMessages = [
    {
      id: 'msg-1',
      content: 'Hello',
      role: 'user',
      parentId: null,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      model: null,
      provider: null,
    },
    {
      id: 'msg-2',
      content: 'Hi there!',
      role: 'assistant',
      parentId: 'msg-1',
      createdAt: 1700000001000,
      updatedAt: 1700000001000,
      model: 'gpt-4',
      provider: 'openai',
    },
    {
      id: 'msg-3',
      content: LOADING_FLAT,
      role: 'assistant',
      parentId: 'msg-2',
      createdAt: 1700000002000,
      updatedAt: 1700000002000,
    },
  ] as UIChatMessage[];

  const mockTopic: ChatTopic = {
    id: 'topic-1',
    title: 'Test Topic',
    favorite: true,
    createdAt: 1700000000000,
    updatedAt: 1700000003000,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should export messages with correct structure', () => {
    const result = generateFullExport({
      messages: mockMessages,
      withSystemRole: false,
      includeTool: false,
      systemRole: '',
    });

    expect(result.version).toBe('2.0');
    expect(result.exportedAt).toBe('2024-01-01T00:00:00.000Z');
    expect(result.messages).toHaveLength(2); // Excluding loading message
  });

  it('should include topic title when provided', () => {
    const result = generateFullExport({
      messages: mockMessages,
      withSystemRole: false,
      includeTool: false,
      systemRole: '',
      topic: mockTopic,
    });

    expect(result.title).toBe('Test Topic');
  });

  it('should not include title when topic not provided', () => {
    const result = generateFullExport({
      messages: mockMessages,
      withSystemRole: false,
      includeTool: false,
      systemRole: '',
    });

    expect(result.title).toBeUndefined();
  });

  it('should include system role message when withSystemRole is true', () => {
    const systemRole = 'I am a helpful assistant';
    const result = generateFullExport({
      messages: mockMessages,
      withSystemRole: true,
      includeTool: false,
      systemRole,
    });

    expect(result.messages[0].role).toBe('system');
    expect(result.messages[0].content).toBe(systemRole);
    expect(result.messages[0].id).toBe('system-role');
    // system role message doesn't have parentId field
    expect(result.messages[0].parentId).toBeUndefined();
  });

  it('should preserve message metadata', () => {
    const result = generateFullExport({
      messages: mockMessages,
      withSystemRole: false,
      includeTool: false,
      systemRole: '',
    });

    const userMessage = result.messages.find((m) => m.id === 'msg-1');
    const assistantMessage = result.messages.find((m) => m.id === 'msg-2');

    // parentId is cleaned when null (cleanObject removes null values)
    expect(userMessage?.parentId).toBeUndefined();
    expect(assistantMessage?.parentId).toBe('msg-1');
    expect(assistantMessage?.model).toBe('gpt-4');
    expect(assistantMessage?.provider).toBe('openai');
  });

  it('should convert timestamps to ISO format', () => {
    const result = generateFullExport({
      messages: mockMessages,
      withSystemRole: false,
      includeTool: false,
      systemRole: '',
    });

    const message = result.messages[0];
    expect(message.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/);
    expect(message.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/);
  });

  it('should filter out loading messages', () => {
    const result = generateFullExport({
      messages: mockMessages,
      withSystemRole: false,
      includeTool: false,
      systemRole: '',
    });

    expect(result.messages.some((m) => m.content === LOADING_FLAT)).toBeFalsy();
  });
  // https://github.com/lobehub/lobehub/issues/23327
  it('keeps a user message whose text is exactly LOADING_FLAT, so the reply parentId resolves', () => {
    const result = generateFullExport({
      messages: [
        { id: 'u', content: '...', role: 'user', createdAt: 1, updatedAt: 1 },
        { id: 'a', content: 'OK', parentId: 'u', role: 'assistant', createdAt: 2, updatedAt: 2 },
      ] as UIChatMessage[],
      withSystemRole: false,
      includeTool: false,
      systemRole: '',
    });

    expect(result.messages.map((m) => [m.id, m.content, m.parentId])).toEqual([
      ['u', '...', undefined],
      ['a', 'OK', 'u'],
    ]);
  });

  it('re-points children of a dropped placeholder to its parent', () => {
    const result = generateFullExport({
      messages: [
        { id: 'u', content: 'hi', role: 'user', createdAt: 1, updatedAt: 1 },
        {
          id: 'p',
          content: LOADING_FLAT,
          parentId: 'u',
          role: 'assistant',
          createdAt: 2,
          updatedAt: 2,
        },
        { id: 'u2', content: 'again', parentId: 'p', role: 'user', createdAt: 3, updatedAt: 3 },
      ] as UIChatMessage[],
      withSystemRole: false,
      includeTool: false,
      systemRole: '',
    });

    const ids = new Set(result.messages.map((m) => m.id));
    expect([...ids]).toEqual(['u', 'u2']);
    expect(result.messages.every((m) => !m.parentId || ids.has(m.parentId))).toBe(true);
    expect(result.messages[1].parentId).toBe('u');
  });
});
