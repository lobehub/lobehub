import type {
  SingleSkillImportSource,
  SkillImportSource,
} from '@/features/SkillStore/SkillImportModal';

export type MarketSkillImportChoice = SkillImportSource;

export interface MarketSkillImportHandlers {
  onOpenGithub: () => void;
  onOpenSingleModal: (source: SingleSkillImportSource) => void;
}

/**
 * Dispatches a choice from the Skills catalog's import dropdown: GitHub opens
 * the catalog's dedicated repository picker page, while link and archive each
 * open a focused single-source modal without a redundant source switcher.
 */
export const selectMarketSkillImport = (
  choice: MarketSkillImportChoice,
  handlers: MarketSkillImportHandlers,
) => {
  if (choice === 'github') {
    handlers.onOpenGithub();
    return;
  }
  handlers.onOpenSingleModal(choice);
};
