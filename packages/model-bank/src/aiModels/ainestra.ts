import type { AIChatModelCard } from '../types/aiModel';

// Ainestra Cloud exposes live models via GET /v1/models; keep predefined list empty
// so users always fetch the exact models enabled on their API key.
const ainestraChatModels: AIChatModelCard[] = [];

export const allModels = [...ainestraChatModels];

export default allModels;
