export const isManagedChatEnabled = () => process.env.HYX_MANAGED_CHAT === '1';

export const getManagedChatModelIds = () => [
  ...new Set(
    (process.env.HYX_CHAT_MODELS ?? '')
      .split(',')
      .map((model) => model.trim())
      .filter(Boolean),
  ),
];
