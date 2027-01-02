import type { AIChatModelCard } from '../types/aiModel';

// Scrokroad's catalog changes with what is callable, so nothing is predefined here: the list,
// with context window, max output, tool and reasoning support and prices, is fetched from the
// API's own /v1/models (see packages/model-runtime/src/providers/scrokroad).
const scrokroadChatModels: AIChatModelCard[] = [];

export const allModels = [...scrokroadChatModels];

export default allModels;
