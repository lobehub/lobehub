import type { ChatToolChoice } from '../types/chat';

export const isForcedToolChoice = (choice: ChatToolChoice | undefined) =>
  !!choice && choice !== 'auto' && choice !== 'none';

export const forcedToolChoiceInstruction = (choice: ChatToolChoice) =>
  typeof choice === 'object'
    ? `You must respond by calling the \`${choice.function.name}\` tool. Do not reply with plain text.`
    : 'You must respond by calling one of the provided tools. Do not reply with plain text.';
