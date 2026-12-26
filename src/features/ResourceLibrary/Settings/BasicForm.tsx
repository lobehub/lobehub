'use client';

import { Button, Flexbox, Input, TextArea, toast } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FORM_STYLE } from '@/const/layoutTokens';
import CoverPicker from '@/features/LibraryCover/CoverPicker';
import type { KnowledgeBaseItem } from '@/types/knowledgeBase';

import { useBasicDraft } from './useBasicDraft';

/** Name, description and cover; saved together with one button. */
const BasicForm = memo<{ library: KnowledgeBaseItem }>(({ library }) => {
  const { t } = useTranslation(['file', 'knowledgeBase']);
  const form = useForm();
  const draft = useBasicDraft(library);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await draft.save();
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
            aria-invalid={!draft.nameValid}
            aria-label={t('library.settings.name')}
            placeholder={t('createNew.name.placeholder', { ns: 'knowledgeBase' })}
            value={draft.name}
            onChange={(e) => draft.setName(e.target.value)}
          />
        ),
        desc: draft.nameValid ? undefined : t('createNew.name.required', { ns: 'knowledgeBase' }),
        label: t('library.settings.name'),
      },
      {
        children: (
          <TextArea
            aria-label={t('library.settings.description')}
            autoSize={{ maxRows: 8, minRows: 3 }}
            placeholder={t('createNew.description.placeholder', { ns: 'knowledgeBase' })}
            value={draft.description}
            onChange={(e) => draft.setDescription(e.target.value)}
          />
        ),
        label: t('library.settings.description'),
      },
      {
        children: <CoverPicker seed={library.id} value={draft.cover} onChange={draft.setCover} />,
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
          disabled={!draft.nameValid || !draft.changed}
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
