interface SystemMessageLike {
  content?: unknown;
  role: string;
}

// Empty or whitespace-only system prompts are dropped: Anthropic rejects them.
export const systemPromptText = (messages: readonly SystemMessageLike[]): string | undefined =>
  messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .filter((content): content is string => typeof content === 'string' && !!content.trim())
    .join('\n\n') || undefined;
