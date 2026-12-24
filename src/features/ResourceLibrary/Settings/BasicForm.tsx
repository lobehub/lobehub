'use client';

import { Button, Flexbox, Input, TextArea, toast } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FORM_STYLE } from '@/const/layoutTokens';
import CoverPicker from '@/features/LibraryCover/CoverPicker';
import { libraryCoverOf } from '@/features/LibraryCover/presets';
import { useKnowledgeBaseStore } from '@/store/library';
import type { KnowledgeBaseItem } from '@/types/knowledgeBase';

/** Name, description and cover; saved together with one button. */
const BasicForm = memo<{ library: KnowledgeBaseItem }>(({ library }) => {
  const { t } = useTranslation(['file', 'knowledgeBase']);
  const form = useForm();
  const updateKnowledgeBase = useKnowledgeBaseStore((s) => s.updateKnowledgeBase);
  const updateKnowledgeBaseCover = useKnowledgeBaseStore((s) => s.updateKnowledgeBaseCover);

  const savedCover = libraryCoverOf(library.settings) ?? null;
  const savedDescription = library.description ?? '';
  const [name, setName] = useState(library.name);
  const [description, setDescription] = useState(savedDescription);
  const [cover, setCover] = useState<string | null>(savedCover);
  const [saving, setSaving] = useState(false);

  const nextName = name.trim();
  const nextDescription = description.trim();
  const textChanged = nextName !== library.name || nextDescription !== savedDescription;
  const coverChanged = cover !== savedCover;

  const handleSave = async () => {
    setSaving(true);
    try {
      if (textChanged)
        await updateKnowledgeBase(library.id, { description: nextDescription, name: nextName });
      if (coverChanged) await updateKnowledgeBaseCover(library.id, cover);
      toast.success(t('library.settings.saved'));
    } catch (error) {
      console.error(error);
      toast.error(t('library.settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const group: FormGroupItem = {
    children: [
      {
        children: (
          <Input
            aria-invalid={!nextName}
            aria-label={t('library.settings.name')}
            placeholder={t('createNew.name.placeholder', { ns: 'knowledgeBase' })}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        ),
        desc: nextName ? undefined : t('createNew.name.required', { ns: 'knowledgeBase' }),
        label: t('library.settings.name'),
      },
      {
        children: (
          <TextArea
            aria-label={t('library.settings.description')}
            autoSize={{ maxRows: 8, minRows: 3 }}
            placeholder={t('createNew.description.placeholder', { ns: 'knowledgeBase' })}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        ),
        label: t('library.settings.description'),
      },
      {
        children: <CoverPicker seed={library.id} value={cover} onChange={setCover} />,
        desc: t('library.settings.coverDesc'),
        label: t('createNew.cover.label', { ns: 'knowledgeBase' }),
      },
    ],
    title: t('createNew.formTitle', { ns: 'knowledgeBase' }),
  };

  return (
    <Flexbox gap={12}>
      <Form
        collapsible={false}
        form={form}
        items={[group]}
        itemsType={'group'}
        variant={'filled'}
        {...FORM_STYLE}
      />
      <Flexbox horizontal justify={'flex-end'}>
        <Button
          disabled={!nextName || !(textChanged || coverChanged)}
          loading={saving}
          type={'primary'}
          onClick={handleSave}
        >
          {t('createNew.edit.confirm', { ns: 'knowledgeBase' })}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

BasicForm.displayName = 'LibrarySettingsBasicForm';

export default BasicForm;
