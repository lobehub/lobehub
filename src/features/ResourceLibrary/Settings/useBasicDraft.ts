import { useState } from 'react';

import { libraryCoverOf } from '@/features/LibraryCover/presets';
import { useKnowledgeBaseStore } from '@/store/library';
import type { KnowledgeBaseItem } from '@/types/knowledgeBase';

/**
 * Unsaved edits of a library's name, description and cover.
 *
 * Drafts hold only what the user edited (`undefined` = untouched): a field left
 * alone follows the library when its cached copy is refreshed, and saving
 * submits the edited fields only.
 */
export const useBasicDraft = (library: KnowledgeBaseItem) => {
  const updateKnowledgeBase = useKnowledgeBaseStore((s) => s.updateKnowledgeBase);
  const updateKnowledgeBaseCover = useKnowledgeBaseStore((s) => s.updateKnowledgeBaseCover);

  const [nameDraft, setName] = useState<string>();
  const [descriptionDraft, setDescription] = useState<string>();
  const [coverDraft, setCover] = useState<string | null>();

  const savedCover = libraryCoverOf(library.settings) ?? null;
  const savedDescription = library.description ?? '';
  const name = nameDraft ?? library.name;
  const description = descriptionDraft ?? savedDescription;
  const cover = coverDraft === undefined ? savedCover : coverDraft;

  const nextName = name.trim();
  const nextDescription = description.trim();
  const nameChanged = nameDraft !== undefined && nextName !== library.name;
  const descriptionChanged = descriptionDraft !== undefined && nextDescription !== savedDescription;
  const coverChanged = cover !== savedCover;

  const save = async () => {
    if (nameChanged || descriptionChanged)
      await updateKnowledgeBase(library.id, {
        ...(nameChanged && { name: nextName }),
        ...(descriptionChanged && { description: nextDescription }),
      });
    if (coverChanged) await updateKnowledgeBaseCover(library.id, cover);

    // Saved drafts are done; anything edited while saving stays.
    setName((draft) => (draft === nameDraft ? undefined : draft));
    setDescription((draft) => (draft === descriptionDraft ? undefined : draft));
    setCover((draft) => (draft === coverDraft ? undefined : draft));
  };

  return {
    changed: nameChanged || descriptionChanged || coverChanged,
    cover,
    description,
    name,
    nameValid: !!nextName,
    save,
    setCover,
    setDescription,
    setName,
  };
};
