import type { AIChatModelCard } from '../types/aiModel';

// WowRouter serves a large, frequently changing catalog (including free
// models), so nothing is predefined here: the list is fetched from its
// public /v1/models endpoint, which carries context, output limits and
// per-token pricing for every model.
const wowRouterModels: AIChatModelCard[] = [];

export const allModels = [...wowRouterModels];

export default allModels;
