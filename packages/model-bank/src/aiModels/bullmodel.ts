import type { AIChatModelCard } from '../types/aiModel';

// BullModel exposes a live catalog across 220+ models via GET /v1/models
// (see packages/model-runtime/src/providers/bullmodel).
const bullmodelChatModels: AIChatModelCard[] = [];

export const allModels = [...bullmodelChatModels];

export default allModels;
