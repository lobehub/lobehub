import type {
  UserMemoryEntityDetail,
  UserMemoryEntityNameKind,
  UserMemoryEntitySummary,
  UserMemoryEntityType,
} from '@lobechat/types';
import {
  ActionIcon,
  Button,
  confirmModal,
  DropdownMenu,
  Icon,
  Input,
  Select,
  Switch,
  TextArea,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowLeftIcon,
  CheckIcon,
  GitMergeIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  ENTITY_NAME_KINDS,
  ENTITY_TYPE_LABEL_KEYS,
  GLOSSARY_ENTITY_TYPES,
  NAME_KIND_LABEL_KEYS,
  OPERATION_LABEL_KEYS,
  RELATION_LABEL_KEYS,
} from './constants';
import { openAddNameModal, openMergeGlossaryModal } from './modals';
import type { useGlossaryActions } from './useGlossaryData';

const styles = stylex.create({
  scroll: {
    flex: '1',
    height: '100%',
    minWidth: 0,
    overflowY: 'auto',
  },
  column: {
    display: 'flex',
    flexDirection: 'column',
    gap: '32px',
    marginInline: 'auto',
    maxWidth: '720px',
    paddingBlockEnd: '64px',
    paddingBlockStart: '32px',
    paddingInline: '32px',
  },
  columnMobile: {
    paddingBlockStart: '20px',
    paddingInline: '16px',
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  backBtn: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: 'transparent',
    borderStyle: 'none',
    color: {
      'default': cssVar.colorTextSecondary,
      ':hover': cssVar.colorText,
    },
    cursor: 'pointer',
    display: 'inline-flex',
    fontSize: '14px',
    gap: '4px',
    paddingBlock: '4px',
    paddingInline: 0,
  },
  eyebrowRow: {
    alignItems: 'center',
    display: 'flex',
    gap: '12px',
    justifyContent: 'space-between',
  },
  eyebrow: {
    alignItems: 'center',
    color: cssVar.colorTextTertiary,
    display: 'flex',
    flexWrap: 'wrap',
    fontSize: '12px',
    gap: '8px',
  },
  actions: {
    alignItems: 'center',
    display: 'flex',
    gap: '8px',
  },
  title: {
    color: cssVar.colorText,
    fontSize: '24px',
    fontWeight: 600,
    lineHeight: '32px',
    marginBlock: 0,
    marginInline: 0,
  },
  summary: {
    color: cssVar.colorTextSecondary,
    fontSize: '14px',
    lineHeight: '22px',
    marginBlock: 0,
    marginInline: 0,
  },
  aiBanner: {
    alignItems: 'center',
    backgroundColor: cssVar.colorBgContainerSecondary,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: '1px',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '12px',
    justifyContent: 'space-between',
    paddingBlock: '12px',
    paddingInline: '16px',
  },
  aiText: {
    color: cssVar.colorTextSecondary,
    flex: '1',
    fontSize: '12px',
    lineHeight: '20px',
    minWidth: '200px',
  },
  aiStrong: {
    color: cssVar.colorText,
    fontWeight: 600,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  sectionHead: {
    alignItems: 'center',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: '1px',
    display: 'flex',
    justifyContent: 'space-between',
    paddingBlockEnd: '8px',
  },
  sectionTitle: {
    color: cssVar.colorText,
    fontSize: '14px',
    fontWeight: 600,
    marginBlock: 0,
    marginInline: 0,
  },
  editForm: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  fieldLabel: {
    color: cssVar.colorTextSecondary,
    fontSize: '12px',
    marginBlockEnd: '4px',
  },
  switchList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  switchRow: {
    alignItems: 'center',
    display: 'flex',
    gap: '16px',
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
  nameList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  nameRow: {
    alignItems: 'center',
    backgroundColor: cssVar.colorBgContainerSecondary,
    borderRadius: cssVar.borderRadius,
    display: 'flex',
    gap: '12px',
    justifyContent: 'space-between',
    paddingBlock: '8px',
    paddingInline: '12px',
  },
  nameText: {
    color: cssVar.colorText,
    fontSize: '14px',
  },
  nameWrong: {
    color: cssVar.colorError,
    textDecorationLine: 'line-through',
  },
  nameControls: {
    alignItems: 'center',
    display: 'flex',
    gap: '8px',
  },
  muted: {
    color: cssVar.colorTextTertiary,
    fontSize: '12px',
  },
  linkList: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
  },
  linkChip: {
    backgroundColor: {
      'default': cssVar.colorFillTertiary,
      ':hover': cssVar.colorFillSecondary,
    },
    borderRadius: cssVar.borderRadiusSM,
    borderStyle: 'none',
    color: cssVar.colorText,
    cursor: 'pointer',
    fontSize: '12px',
    paddingBlock: '4px',
    paddingInline: '8px',
  },
  auditList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  auditRow: {
    alignItems: 'baseline',
    color: cssVar.colorTextSecondary,
    display: 'flex',
    fontSize: '12px',
    gap: '16px',
    justifyContent: 'space-between',
  },
  auditTime: {
    color: cssVar.colorTextTertiary,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
});

interface DetailPageProps {
  actions: ReturnType<typeof useGlossaryActions>;
  allItems: UserMemoryEntitySummary[];
  detail: UserMemoryEntityDetail;
  hasWorkspace: boolean;
  isMobile?: boolean;
  onBack?: () => void;
  onSelectEntity: (id: string | null) => void;
}

const DetailPage = ({
  actions,
  allItems,
  detail,
  hasWorkspace,
  isMobile,
  onBack,
  onSelectEntity,
}: DetailPageProps) => {
  const { i18n, t } = useTranslation('memory');
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(detail.name);
  const [type, setType] = useState<UserMemoryEntityType>(detail.type);
  const [shortDef, setShortDef] = useState(detail.glossary?.shortDefinition ?? '');
  const [description, setDescription] = useState(detail.description ?? '');
  const [url, setUrl] = useState(detail.glossary?.url ?? '');
  const [saving, setSaving] = useState(false);

  const glossaryEnabled = Boolean(detail.glossary?.enabled);
  const autoMatchEnabled = Boolean(detail.glossary?.autoMatch);

  const startEdit = () => {
    setName(detail.name);
    setType(detail.type);
    setShortDef(detail.glossary?.shortDefinition ?? '');
    setDescription(detail.description ?? '');
    setUrl(detail.glossary?.url ?? '');
    setEditing(true);
  };

  const handleSave = async () => {
    if (!name.trim()) return;
    setSaving(true);
    try {
      await actions.update(detail.id, {
        description: description.trim() || null,
        glossary: {
          autoMatch: autoMatchEnabled,
          enabled: glossaryEnabled,
          icon: detail.glossary?.icon ?? null,
          shortDefinition: shortDef.trim() || null,
          url: url.trim() || null,
        },
        name: name.trim(),
        type,
      });
      toast.success({ title: t('glossary.toast.saved') });
      setEditing(false);
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    } finally {
      setSaving(false);
    }
  };

  const handleVerify = async () => {
    try {
      await actions.verify(detail.id);
      toast.success({ title: t('glossary.toast.verified') });
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    }
  };

  const handleReject = () => {
    confirmModal({
      cancelText: t('glossary.actions.cancel'),
      content: t('glossary.reject.content'),
      okButtonProps: { danger: true },
      okText: t('glossary.actions.remove'),
      onOk: async () => {
        try {
          await actions.reject(detail.id);
          onSelectEntity(null);
          toast.success({ title: t('glossary.toast.removed', { name: detail.name }) });
        } catch {
          toast.error({ title: t('glossary.toast.actionFailed') });
        }
      },
      title: t('glossary.reject.title', { name: detail.name }),
    });
  };

  const handleDelete = () => {
    confirmModal({
      cancelText: t('glossary.actions.cancel'),
      content: t('glossary.delete.content'),
      okButtonProps: { danger: true },
      okText: t('glossary.actions.delete'),
      onOk: async () => {
        try {
          await actions.remove(detail.id);
          onSelectEntity(null);
          toast.success({ title: t('glossary.toast.deleted', { name: detail.name }) });
        } catch {
          toast.error({ title: t('glossary.toast.actionFailed') });
        }
      },
      title: t('glossary.delete.title', { name: detail.name }),
    });
  };

  const handleOpenMerge = () => {
    const candidates = allItems.filter(
      (item) => item.id !== detail.id && item.workspaceId === detail.workspaceId,
    );
    if (candidates.length === 0) {
      toast.info({ title: t('glossary.merge.noCandidates') });
      return;
    }
    openMergeGlossaryModal({
      candidates,
      onMerge: async (targetId) => {
        await actions.merge({ sourceEntityId: detail.id, targetEntityId: targetId });
        toast.success({ title: t('glossary.toast.merged') });
        onSelectEntity(targetId);
      },
      source: detail,
      title: t('glossary.merge.title'),
    });
  };

  const handleToggleGlossary = async (enabled: boolean) => {
    try {
      await actions.update(detail.id, {
        glossary: {
          autoMatch: enabled ? autoMatchEnabled : false,
          enabled,
          icon: detail.glossary?.icon ?? null,
          shortDefinition: detail.glossary?.shortDefinition ?? null,
          url: detail.glossary?.url ?? null,
        },
      });
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    }
  };

  const handleToggleAutoMatch = async (autoMatch: boolean) => {
    try {
      await actions.update(detail.id, {
        glossary: {
          autoMatch,
          enabled: true,
          icon: detail.glossary?.icon ?? null,
          shortDefinition: detail.glossary?.shortDefinition ?? null,
          url: detail.glossary?.url ?? null,
        },
      });
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    }
  };

  const handleToggleVisibility = async (isPublic: boolean) => {
    try {
      await actions.update(detail.id, { visibility: isPublic ? 'public' : 'private' });
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    }
  };

  return (
    <main aria-label={detail.name} {...stylex.props(styles.scroll)}>
      <div {...stylex.props(styles.column, isMobile && styles.columnMobile)}>
        <header {...stylex.props(styles.header)}>
          {isMobile && onBack && (
            <button type={'button'} {...stylex.props(styles.backBtn)} onClick={onBack}>
              <Icon icon={ArrowLeftIcon} />
              {t('glossary.actions.backToList')}
            </button>
          )}

          <div {...stylex.props(styles.eyebrowRow)}>
            <div {...stylex.props(styles.eyebrow)}>
              <span>{t(ENTITY_TYPE_LABEL_KEYS[detail.type] as any)}</span>
              <span>·</span>
              <span>
                {detail.visibility === 'public'
                  ? t('glossary.scope.workspace')
                  : t('glossary.scope.personal')}
              </span>
            </div>

            <div {...stylex.props(styles.actions)}>
              <Button icon={<Icon icon={GitMergeIcon} />} size={'small'} onClick={handleOpenMerge}>
                {t('glossary.actions.merge')}
              </Button>
              <DropdownMenu
                items={[
                  {
                    icon: <Icon icon={PencilIcon} />,
                    key: 'edit',
                    label: t('glossary.actions.edit'),
                    onClick: startEdit,
                  },
                  {
                    danger: true,
                    icon: <Icon icon={Trash2Icon} />,
                    key: 'delete',
                    label: t('glossary.actions.delete'),
                    onClick: handleDelete,
                  },
                ]}
              >
                <ActionIcon
                  icon={MoreHorizontalIcon}
                  size={'small'}
                  title={t('glossary.actions.more')}
                />
              </DropdownMenu>
            </div>
          </div>

          <h1 {...stylex.props(styles.title)}>{detail.name}</h1>
          {(detail.glossary?.shortDefinition || detail.description) && !editing && (
            <p {...stylex.props(styles.summary)}>
              {detail.glossary?.shortDefinition || detail.description}
            </p>
          )}
        </header>

        {detail.aiGenerated && (
          <div {...stylex.props(styles.aiBanner)}>
            <div {...stylex.props(styles.aiText)}>
              <span {...stylex.props(styles.aiStrong)}>{t('glossary.aiBanner.notice')}</span>{' '}
              {t('glossary.aiBanner.detail')}
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button
                icon={<Icon icon={CheckIcon} />}
                size={'small'}
                type={'primary'}
                onClick={handleVerify}
              >
                {t('glossary.actions.verify')}
              </Button>
              <Button size={'small'} onClick={handleReject}>
                {t('glossary.actions.remove')}
              </Button>
            </div>
          </div>
        )}

        <section {...stylex.props(styles.section)}>
          <div {...stylex.props(styles.sectionHead)}>
            <h2 {...stylex.props(styles.sectionTitle)}>{t('glossary.section.definition')}</h2>
            {!editing && (
              <Button size={'small'} type={'text'} onClick={startEdit}>
                {t('glossary.actions.edit')}
              </Button>
            )}
          </div>

          {editing ? (
            <div {...stylex.props(styles.editForm)}>
              <div>
                <div {...stylex.props(styles.fieldLabel)}>{t('glossary.form.name')}</div>
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div>
                <div {...stylex.props(styles.fieldLabel)}>{t('glossary.form.type')}</div>
                <Select
                  value={type}
                  options={GLOSSARY_ENTITY_TYPES.map((item) => ({
                    label: t(ENTITY_TYPE_LABEL_KEYS[item] as any),
                    value: item,
                  }))}
                  onChange={(val) => setType(val as UserMemoryEntityType)}
                />
              </div>
              <div>
                <div {...stylex.props(styles.fieldLabel)}>{t('glossary.form.shortDefinition')}</div>
                <TextArea rows={2} value={shortDef} onChange={(e) => setShortDef(e.target.value)} />
              </div>
              <div>
                <div {...stylex.props(styles.fieldLabel)}>{t('glossary.form.description')}</div>
                <TextArea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div>
                <div {...stylex.props(styles.fieldLabel)}>{t('glossary.form.url')}</div>
                <Input value={url} onChange={(e) => setUrl(e.target.value)} />
              </div>
              <div {...stylex.props(styles.actions)}>
                <Button loading={saving} size={'small'} type={'primary'} onClick={handleSave}>
                  {t('glossary.actions.save')}
                </Button>
                <Button size={'small'} onClick={() => setEditing(false)}>
                  {t('glossary.actions.cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <div {...stylex.props(styles.switchList)}>
              {detail.description && detail.description !== detail.glossary?.shortDefinition && (
                <p {...stylex.props(styles.summary)}>{detail.description}</p>
              )}
              {detail.glossary?.url && (
                <a
                  href={detail.glossary.url}
                  rel={'noopener noreferrer'}
                  target={'_blank'}
                  {...stylex.props(styles.muted)}
                >
                  {detail.glossary.url}
                </a>
              )}
              <div {...stylex.props(styles.switchRow)}>
                <div>
                  <div {...stylex.props(styles.switchTitle)}>{t('glossary.toggle.enable')}</div>
                  <div {...stylex.props(styles.switchDesc)}>{t('glossary.toggle.enableDesc')}</div>
                </div>
                <Switch checked={glossaryEnabled} onChange={handleToggleGlossary} />
              </div>
              <div {...stylex.props(styles.switchRow)}>
                <div>
                  <div {...stylex.props(styles.switchTitle)}>{t('glossary.form.autoMatch')}</div>
                  <div {...stylex.props(styles.switchDesc)}>{t('glossary.form.autoMatchDesc')}</div>
                </div>
                <Switch checked={autoMatchEnabled} onChange={handleToggleAutoMatch} />
              </div>
              {hasWorkspace && detail.workspaceId && (
                <div {...stylex.props(styles.switchRow)}>
                  <div>
                    <div {...stylex.props(styles.switchTitle)}>
                      {t('glossary.form.shareWorkspace')}
                    </div>
                    <div {...stylex.props(styles.switchDesc)}>
                      {t('glossary.form.shareWorkspaceDesc')}
                    </div>
                  </div>
                  <Switch
                    checked={detail.visibility === 'public'}
                    onChange={handleToggleVisibility}
                  />
                </div>
              )}
            </div>
          )}
        </section>

        <section {...stylex.props(styles.section)}>
          <div {...stylex.props(styles.sectionHead)}>
            <h2 {...stylex.props(styles.sectionTitle)}>{t('glossary.section.names')}</h2>
            <Button
              icon={<Icon icon={PlusIcon} />}
              size={'small'}
              type={'text'}
              onClick={() =>
                openAddNameModal({
                  onAdd: async (aliasName, kind) => {
                    await actions.addName(detail.id, aliasName, kind);
                    toast.success({ title: t('glossary.toast.nameAdded') });
                  },
                  title: t('glossary.names.modalTitle'),
                })
              }
            >
              {t('glossary.actions.addName')}
            </Button>
          </div>

          {detail.names.length === 0 ? (
            <span {...stylex.props(styles.muted)}>{t('glossary.names.empty')}</span>
          ) : (
            <div {...stylex.props(styles.nameList)}>
              {detail.names.map((item) => (
                <div key={item.id} {...stylex.props(styles.nameRow)}>
                  <span
                    {...stylex.props(styles.nameText, item.kind === 'wrong' && styles.nameWrong)}
                  >
                    {item.name}
                  </span>
                  <div {...stylex.props(styles.nameControls)}>
                    <Select
                      size={'small'}
                      value={item.kind}
                      options={ENTITY_NAME_KINDS.map((kind) => ({
                        label: t(NAME_KIND_LABEL_KEYS[kind] as any),
                        value: kind,
                      }))}
                      onChange={async (nextKind) => {
                        try {
                          await actions.updateNameKind(
                            detail.id,
                            item.id,
                            nextKind as UserMemoryEntityNameKind,
                          );
                        } catch {
                          toast.error({ title: t('glossary.toast.actionFailed') });
                        }
                      }}
                    />
                    <ActionIcon
                      icon={XIcon}
                      size={'small'}
                      title={t('glossary.actions.remove')}
                      onClick={async () => {
                        try {
                          await actions.removeName(detail.id, item.id);
                        } catch {
                          toast.error({ title: t('glossary.toast.actionFailed') });
                        }
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {(detail.parent || detail.children.length > 0 || detail.edges.length > 0) && (
          <section {...stylex.props(styles.section)}>
            <div {...stylex.props(styles.sectionHead)}>
              <h2 {...stylex.props(styles.sectionTitle)}>{t('glossary.section.relations')}</h2>
            </div>
            <div {...stylex.props(styles.linkList)}>
              {detail.parent && (
                <button
                  type={'button'}
                  {...stylex.props(styles.linkChip)}
                  onClick={() => onSelectEntity(detail.parent!.id)}
                >
                  {t('glossary.relation.parent')}: {detail.parent.name}
                </button>
              )}
              {detail.children.map((child) => (
                <button
                  key={child.id}
                  type={'button'}
                  {...stylex.props(styles.linkChip)}
                  onClick={() => onSelectEntity(child.id)}
                >
                  {t('glossary.relation.child')}: {child.name}
                </button>
              ))}
              {detail.edges.map((edge) =>
                edge.otherEntity ? (
                  <button
                    key={edge.id}
                    type={'button'}
                    {...stylex.props(styles.linkChip)}
                    onClick={() => onSelectEntity(edge.otherEntity!.id)}
                  >
                    {t(RELATION_LABEL_KEYS[edge.relation] as any)}: {edge.otherEntity.name}
                  </button>
                ) : null,
              )}
            </div>
          </section>
        )}

        {detail.operations.length > 0 && (
          <section {...stylex.props(styles.section)}>
            <div {...stylex.props(styles.sectionHead)}>
              <h2 {...stylex.props(styles.sectionTitle)}>{t('glossary.section.history')}</h2>
            </div>
            <div {...stylex.props(styles.auditList)}>
              {detail.operations.slice(0, 10).map((op) => {
                const localizedReason =
                  op.reason === 'verified_by_user' || op.reason === 'Verified by user'
                    ? t('glossary.opReason.verified')
                    : op.reason;

                return (
                  <div key={op.id} {...stylex.props(styles.auditRow)}>
                    <span>
                      {t(OPERATION_LABEL_KEYS[op.op] as any)}
                      {localizedReason ? ` · ${localizedReason}` : ''}
                    </span>
                    <span {...stylex.props(styles.auditTime)}>
                      {new Date(op.createdAt).toLocaleString(i18n.language)}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </main>
  );
};

export default DetailPage;
