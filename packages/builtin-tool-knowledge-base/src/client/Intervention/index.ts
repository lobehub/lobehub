import { KnowledgeBaseApiName } from '../../types';
import DeleteKnowledgeBase from './DeleteKnowledgeBase';

/**
 * Knowledge Base Intervention Components Registry
 */
export const KnowledgeBaseInterventions = {
  [KnowledgeBaseApiName.deleteKnowledgeBase]: DeleteKnowledgeBase,
};
