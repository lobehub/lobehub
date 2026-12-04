import type { AIChatModelCard } from '../types/aiModel';

// HopBase scopes model availability to the package groups attached to each API key.
// Models are discovered dynamically from GET /v1/models and enriched with official
// catalog metadata, so no static chat models are predefined here.
const hopbaseChatModels: AIChatModelCard[] = [];

export const allModels = [...hopbaseChatModels];

export default allModels;
