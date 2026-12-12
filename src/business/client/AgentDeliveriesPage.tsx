/**
 * Business slot: an Agent's delivery record — everything it handed back and
 * whether each one passed on the first hand-off.
 *
 * Every entry point to this route is hidden when
 * {@link useAgentDeliveriesSupported} reports "not supported", so the
 * open-source default renders nothing rather than a broken surface.
 */
const AgentDeliveriesPage = (_props: { agentId?: string }) => null;

export default AgentDeliveriesPage;
