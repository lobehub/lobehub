import type { AgentDocumentAudience } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { type AgentDocumentListItem, agentDocumentService } from '@/services/agentDocument';

import type { LoadMode } from './filterRules';

export interface DocumentRulePatch {
  audience?: AgentDocumentAudience;
  /** `0` takes the cap off. */
  maxTokens?: number;
  mode?: LoadMode;
}

/**
 * Saves one document's rule. The requested value shows at once and goes back to the stored one
 * when the save fails.
 */
export const useUpdateDocumentRule = (agentId: string, document: AgentDocumentListItem) => {
  const { t } = useTranslation('setting');
  const [saving, setSaving] = useState<DocumentRulePatch>();

  const update = async (patch: DocumentRulePatch, onFail?: () => void) => {
    if (saving) return;

    setSaving(patch);
    try {
      const updated = await agentDocumentService.updateLoadRule({
        agentId,
        id: document.id,
        rule: patch,
      });
      // The server narrows a document nobody chose an audience for. Say so, or the second column
      // appears to change by itself.
      if (
        patch.mode === 'always' &&
        document.audience === 'all' &&
        updated?.policy?.context?.audience === 'private'
      )
        toast.info(t('settingAgent.documentRules.becamePrivate'));
    } catch (error) {
      console.error('Failed to update the document rule:', error);
      toast.error(t('settingAgent.documentRules.saveFailed'));
      onFail?.();
    } finally {
      setSaving(undefined);
    }
  };

  return { saving, update };
};
