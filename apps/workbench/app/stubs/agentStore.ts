import { reject } from './reject';

// The chat upload action reads agent settings to pick an upload's file
// whitelist, and onboarding reads them while seeding builtin tools. Workbench
// runs neither, and the real store carries the chat and tool stores.
export const getAgentStoreState = reject('getAgentStoreState');
