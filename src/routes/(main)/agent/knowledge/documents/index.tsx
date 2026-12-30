'use client';

import { AgentProfileView } from '../../profile';

/** `/agent/:aid/knowledge/documents` — how the agent uses the documents of its own knowledge base. */
const AgentDocumentRulesPage = () => <AgentProfileView view="documentRules" />;

export default AgentDocumentRulesPage;
