export interface AgentInputGuideProps {
  agentId?: string;
  topicId?: string | null;
}

/**
 * Rendered above the composer of a heterogeneous agent's blank conversation,
 * in the strip the input guards use, and only while no guard is showing. The
 * open-source build keeps this slot empty; downstream builds can override the
 * module via their own `@/business/...` mapping to guide the user's next step
 * for that agent (e.g. connecting their own computer to a coding-plan agent).
 */
const AgentInputGuide = (_props: AgentInputGuideProps) => null;

export default AgentInputGuide;
