import type {
  CreateUserMemoryEntityParams,
  UserMemoryEntityNameKind,
  UserMemoryEntitySummary,
  UserMemoryEntityType,
} from '@lobechat/types';
import {
  Button,
  createModal,
  Input,
  Select,
  Switch,
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  ENTITY_NAME_KINDS,
  ENTITY_TYPE_LABEL_KEYS,
  GLOSSARY_ENTITY_TYPES,
  NAME_KIND_LABEL_KEYS,
} from './constants';

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
    paddingBlock: '8px',
  },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  label: {
    color: cssVar.colorTextSecondary,
    fontSize: '12px',
    fontWeight: 500,
  },
  switchRow: {
    alignItems: 'center',
    display: 'flex',
    gap: '12px',
    justifyContent: 'space-between',
  },
  switchTitle: {
    color: cssVar.colorText,
    fontSize: '14px',
  },
  switchDesc: {
    color: cssVar.colorTextTertiary,
    fontSize: '12px',
  },
  note: {
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    fontSize: '12px',
    lineHeight: '20px',
    paddingBlock: '12px',
    paddingInline: '12px',
  },
  footer: {
    display: 'flex',
    gap: '8px',
    justifyContent: 'flex-end',
    paddingBlockStart: '8px',
  },
});

interface CreateModalBodyProps {
  defaultName?: string;
  hasWorkspace: boolean;
  onCreate: (params: CreateUserMemoryEntityParams) => Promise<UserMemoryEntitySummary>;
  onCreated?: (entity: UserMemoryEntitySummary) => void;
}

const CreateModalBody = ({
  defaultName,
  hasWorkspace,
  onCreate,
  onCreated,
}: CreateModalBodyProps) => {
  const { t } = useTranslation('memory');
  const { close } = useModalContext();
  const [name, setName] = useState(defaultName ?? '');
  const [type, setType] = useState<UserMemoryEntityType>('term');
  const [shortDefinition, setShortDefinition] = useState('');
  const [aliasesText, setAliasesText] = useState('');
  const [url, setUrl] = useState('');
  const [isPublic, setIsPublic] = useState(hasWorkspace);
  const [autoMatch, setAutoMatch] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSubmitting(true);
    try {
      const aliasNames = aliasesText
        .split(/[,，\n]/)
        .map((item) => item.trim())
        .filter(Boolean)
        .map((alias) => ({ kind: 'alias' as const, name: alias }));

      const created = await onCreate({
        glossary: {
          autoMatch,
          enabled: true,
          shortDefinition: shortDefinition.trim() || null,
          url: url.trim() || null,
        },
        name: trimmed,
        names: aliasNames.length > 0 ? aliasNames : undefined,
        scope: hasWorkspace && isPublic ? 'workspace' : 'personal',
        type,
        visibility: hasWorkspace && isPublic ? 'public' : 'private',
      });
      toast.success({ title: t('glossary.toast.created', { name: created.name }) });
      onCreated?.(created);
      close();
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div {...stylex.props(styles.body)}>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.label)}>{t('glossary.form.name')}</span>
        <Input
          autoFocus
          placeholder={t('glossary.form.namePlaceholder')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.label)}>{t('glossary.form.type')}</span>
        <Select
          value={type}
          options={GLOSSARY_ENTITY_TYPES.map((item) => ({
            label: t(ENTITY_TYPE_LABEL_KEYS[item] as any),
            value: item,
          }))}
          onChange={(val) => setType(val as UserMemoryEntityType)}
        />
      </div>

      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.label)}>{t('glossary.form.shortDefinition')}</span>
        <TextArea
          placeholder={t('glossary.form.shortDefinitionPlaceholder')}
          rows={3}
          value={shortDefinition}
          onChange={(e) => setShortDefinition(e.target.value)}
        />
      </div>

      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.label)}>{t('glossary.form.aliases')}</span>
        <Input
          placeholder={t('glossary.form.aliasesPlaceholder')}
          value={aliasesText}
          onChange={(e) => setAliasesText(e.target.value)}
        />
      </div>

      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.label)}>{t('glossary.form.url')}</span>
        <Input
          placeholder={t('glossary.form.urlPlaceholder')}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </div>

      {hasWorkspace && (
        <div {...stylex.props(styles.switchRow)}>
          <div>
            <div {...stylex.props(styles.switchTitle)}>{t('glossary.form.shareWorkspace')}</div>
            <div {...stylex.props(styles.switchDesc)}>{t('glossary.form.shareWorkspaceDesc')}</div>
          </div>
          <Switch checked={isPublic} onChange={setIsPublic} />
        </div>
      )}

      <div {...stylex.props(styles.switchRow)}>
        <div>
          <div {...stylex.props(styles.switchTitle)}>{t('glossary.form.autoMatch')}</div>
          <div {...stylex.props(styles.switchDesc)}>{t('glossary.form.autoMatchDesc')}</div>
        </div>
        <Switch checked={autoMatch} onChange={setAutoMatch} />
      </div>

      <div {...stylex.props(styles.footer)}>
        <Button onClick={close}>{t('glossary.actions.cancel')}</Button>
        <Button
          disabled={!name.trim()}
          loading={submitting}
          type={'primary'}
          onClick={handleSubmit}
        >
          {t('glossary.actions.create')}
        </Button>
      </div>
    </div>
  );
};

export const openCreateGlossaryModal = (props: CreateModalBodyProps & { title: string }) =>
  createModal({
    content: (
      <CreateModalBody
        defaultName={props.defaultName}
        hasWorkspace={props.hasWorkspace}
        onCreate={props.onCreate}
        onCreated={props.onCreated}
      />
    ),
    footer: null,
    title: props.title,
    width: 480,
  });

interface MergeModalBodyProps {
  candidates: UserMemoryEntitySummary[];
  onMerge: (targetId: string) => Promise<void>;
  source: UserMemoryEntitySummary;
}

const MergeModalBody = ({ candidates, onMerge, source }: MergeModalBodyProps) => {
  const { t } = useTranslation('memory');
  const { close } = useModalContext();
  const [targetId, setTargetId] = useState<string>(candidates[0]?.id ?? '');
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    if (!targetId) return;
    setSubmitting(true);
    try {
      await onMerge(targetId);
      close();
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div {...stylex.props(styles.body)}>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.label)}>
          {t('glossary.merge.selectTarget', { name: source.name })}
        </span>
        <Select
          value={targetId || undefined}
          options={candidates.map((item) => ({
            label: item.name,
            value: item.id,
          }))}
          onChange={(val) => setTargetId(String(val))}
        />
      </div>

      <div {...stylex.props(styles.note)}>{t('glossary.merge.consequence')}</div>

      <div {...stylex.props(styles.footer)}>
        <Button onClick={close}>{t('glossary.actions.cancel')}</Button>
        <Button disabled={!targetId} loading={submitting} type={'primary'} onClick={handleConfirm}>
          {t('glossary.actions.mergeConfirm')}
        </Button>
      </div>
    </div>
  );
};

export const openMergeGlossaryModal = (props: MergeModalBodyProps & { title: string }) =>
  createModal({
    content: (
      <MergeModalBody candidates={props.candidates} source={props.source} onMerge={props.onMerge} />
    ),
    footer: null,
    title: props.title,
    width: 440,
  });

interface AddNameModalBodyProps {
  onAdd: (name: string, kind: UserMemoryEntityNameKind) => Promise<void>;
}

const AddNameModalBody = ({ onAdd }: AddNameModalBodyProps) => {
  const { t } = useTranslation('memory');
  const { close } = useModalContext();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<UserMemoryEntityNameKind>('alias');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSubmitting(true);
    try {
      await onAdd(trimmed, kind);
      close();
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div {...stylex.props(styles.body)}>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.label)}>{t('glossary.names.inputLabel')}</span>
        <Input
          autoFocus
          placeholder={t('glossary.names.inputPlaceholder')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.label)}>{t('glossary.names.kindLabel')}</span>
        <Select
          value={kind}
          options={ENTITY_NAME_KINDS.map((item) => ({
            label: t(NAME_KIND_LABEL_KEYS[item] as any),
            value: item,
          }))}
          onChange={(val) => setKind(val as UserMemoryEntityNameKind)}
        />
      </div>

      <div {...stylex.props(styles.footer)}>
        <Button onClick={close}>{t('glossary.actions.cancel')}</Button>
        <Button
          disabled={!name.trim()}
          loading={submitting}
          type={'primary'}
          onClick={handleSubmit}
        >
          {t('glossary.actions.addName')}
        </Button>
      </div>
    </div>
  );
};

export const openAddNameModal = (props: AddNameModalBodyProps & { title: string }) =>
  createModal({
    content: <AddNameModalBody onAdd={props.onAdd} />,
    footer: null,
    title: props.title,
    width: 400,
  });
