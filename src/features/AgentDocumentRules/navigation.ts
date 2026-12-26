import urlJoin from 'url-join';

/** Query parameter that opens the page with its search already filled in. */
export const DOCUMENT_RULES_QUERY = 'q';

/** The page that sets how an agent uses the documents of its own knowledge base. */
export const buildDocumentRulesPath = (agentId: string, keyword?: string) => {
  const path = urlJoin('/agent', agentId, 'knowledge', 'documents');
  return keyword
    ? `${path}?${new URLSearchParams({ [DOCUMENT_RULES_QUERY]: keyword }).toString()}`
    : path;
};
