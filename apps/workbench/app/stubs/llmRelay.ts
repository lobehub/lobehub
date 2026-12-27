import { reject } from './reject';

// Plan, criteria and skill-meta generation relay a model call through this tab,
// and the relay carries the model runtime with the chat, tool and AI-infra
// stores. Workbench reads and reviews acceptances and starts none of those
// calls, so neither build takes the relay.
export const oneShotRelay = reject('oneShotRelay');
