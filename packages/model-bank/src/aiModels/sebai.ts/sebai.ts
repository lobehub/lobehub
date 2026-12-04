import type { AIChatModelCard } from '../types/aiModel';

// Seb AI models, verified live from GET /models (no API key needed).
// No context-window, pricing, or capability figures are declared here —
// Seb AI publishes none — so those fields are left unset (unknown, not false).
const sebaiChatModels: AIChatModelCard[] = [
  { description: 'Seb AI S1 is the balanced general chat model.', displayName: 'Seb AI S1', enabled: true, id: 'seb-ai-s1', type: 'chat' },
  { description: 'Seb AI S1 Pro is the technical model, with more structured answers.', displayName: 'Seb AI S1 Pro', enabled: true, id: 'seb-ai-s1-pro', type: 'chat' },
  { description: 'Seb AI S2 is the rapid model, with concise answers.', displayName: 'Seb AI S2', enabled: true, id: 'seb-ai-s2', type: 'chat' },
  { description: 'Seb AI Coder is the code-focused model.', displayName: 'Seb AI Coder', enabled: true, id: 'seb-ai-coder', type: 'chat' },
  { description: 'Seb AI S3 is the advanced experimental model.', displayName: 'Seb AI S3', enabled: true, id: 'seb-ai-s3', type: 'chat' },
  { description: 'Seb AI S4 is the flagship model.', displayName: 'Seb AI S4', enabled: true, id: 'seb-ai-s4', type: 'chat' },
  { description: 'Seb AI S4.1 is the expanded flagship model.', displayName: 'Seb AI S4.1', enabled: true, id: 'seb-ai-s4-1', type: 'chat' },
];

export const allModels = [...sebaiChatModels];

export default allModels;
