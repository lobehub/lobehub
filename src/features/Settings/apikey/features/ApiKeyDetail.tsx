'use client';

import { Button, confirmModal, Drawer, Flexbox, Switch, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Pencil, Trash } from 'lucide-react';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  API_KEY_FULL_ACCESS_SCOPE,
  type ApiKeyScope,
  isFullAccessApiKey,
} from '@/const/apiKeyScope';
import { densityTokens } from '@/styles/density.stylex';
import { type ApiKeyScope } from '@/const/apiKeyScope';
import { type ApiKeyItem, type UpdateApiKeyParams } from '@/types/apiKey';

import ScopeSelector, {
  fromStoredScopes,
  ScopeOverview,
  toStoredScopes,
} from './ApiKeyModal/ScopeSelector';
import { ApiKeyDisplay, EditableCell } from './index';

const styles = stylex.create({
  fullAccessCard: {
    padding: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  label: { flex: 'none', width: '96px', fontSize: '12px', color: cssVar.colorTextSecondary },
  metaRow: {
    display: 'flex',
    gap: densityTokens['--lobe-density-section-gap'],
    alignItems: 'center',
    minHeight: '28px',
  },
  sectionTitle: { fontSize: '13px', fontWeight: 500, color: cssVar.colorTextSecondary },
  value: { overflow: 'hidden', display: 'flex', alignItems: 'center', fontSize: '13px' },
});

export interface ApiKeyDetailProps {
  apiKey?: ApiKeyItem;
  canDelete: boolean;
  canEdit: boolean;
  manageTooltip: string;
  onClose: () => void;
  onDelete: (id: string) => Promise<void>;
  onUpdate: (id: string, params: UpdateApiKeyParams) => Promise<boolean>;
  open: boolean;
}

interface ApiKeyScopeEditorProps {
  apiKey: ApiKeyItem;
  canEdit: boolean;
  onUpdate: (id: string, params: UpdateApiKeyParams) => Promise<boolean>;
}

const ApiKeyScopeEditor: FC<ApiKeyScopeEditorProps> = ({ apiKey, canEdit, onUpdate }) => {
  const { t } = useTranslation('auth');
  // full access may still carry explicit grants (`device:operate`) beside `*`
  const initial = fromStoredScopes(apiKey.scopes);
  const initialFullAccess = initial.fullAccess;
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fullAccess, setFullAccess] = useState(initialFullAccess);
  const [selected, setSelected] = useState<ApiKeyScope[]>(initial.selected);
  const scopeMissing = !fullAccess && selected.length === 0;

  if (editing) {
    return (
      <Flexbox gap={12}>
        <ScopeSelector
          fullAccess={fullAccess}
          selected={selected}
          onFullAccessChange={setFullAccess}
          onSelectedChange={setSelected}
        />
        <Flexbox horizontal gap={8} justify={'flex-end'}>
          <Button
            variant="ghost"
            onClick={() => {
              setFullAccess(initialFullAccess);
              setSelected(initial.selected);
              setEditing(false);
            }}
          >
            {t('apikey.detail.permissions.cancel')}
          </Button>
          <Button
            disabled={scopeMissing}
            loading={saving}
            variant="primary"
            onClick={async () => {
              setSaving(true);
              try {
                const success = await onUpdate(apiKey.id, {
                  scopes: toStoredScopes(fullAccess, selected),
                });
                if (success) setEditing(false);
              } catch {
                // The mutation owns user-facing error feedback. Keep the
                // editor open so the selected grants are not lost.
              } finally {
                setSaving(false);
              }
            }}
          >
            {t('apikey.detail.permissions.save')}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  }

  return (
    <Flexbox gap={8}>
      {initialFullAccess ? (
        <>
          <Flexbox className={stylex.props(styles.fullAccessCard).className} gap={2}>
            <Text style={{ fontSize: 14 }}>{t('apikey.scopes.fullAccess')}</Text>
            <Text style={{ fontSize: 12 }} type={'secondary'}>
              {t('apikey.form.fields.scopes.fullAccessDescription')}
            </Text>
          </Flexbox>
          {initial.selected.length > 0 && <ScopeOverview scopes={initial.selected} />}
        </>
      ) : (
        <ScopeOverview scopes={apiKey.scopes!} />
      )}
      {canEdit && (
        <Flexbox horizontal justify={'flex-end'}>
          <Button icon={Pencil} variant="ghost" onClick={() => setEditing(true)}>
            {t('apikey.detail.permissions.edit')}
          </Button>
        </Flexbox>
      )}
    </Flexbox>
  );
};

/**
 * Full detail of one API key — the list's scopes column can only truncate.
 * Same management surface as the list rows (rename / toggle / delete), and
 * the scope grid mirrors the creation modal so create and inspect read as one
 * system. The creator may edit scopes in place; admins may revoke other
 * members' keys but cannot change their grants.
 */
const ApiKeyDetail: FC<ApiKeyDetailProps> = ({
  apiKey,
  canDelete,
  canEdit,
  manageTooltip,
  onClose,
  onDelete,
  onUpdate,
  open,
}) => {
  const { t } = useTranslation('auth');

  return (
    <Drawer
      open={open}
      placement={'right'}
      title={t('apikey.detail.title')}
      width={'min(92vw, 520px)'}
      onClose={onClose}
    >
      {apiKey && (
        <Flexbox gap={24}>
          <Flexbox gap={4}>
            <div {...stylex.props(styles.metaRow)}>
              <span {...stylex.props(styles.label)}>{t('apikey.list.columns.name')}</span>
              <span {...stylex.props(styles.value)}>
                <EditableCell
                  disabled={!canEdit}
                  placeholder={t('apikey.display.enterPlaceholder')}
                  type="text"
                  value={apiKey.name}
                  onSubmit={(name) => {
                    if (!canEdit || !name || name === apiKey.name) return;
                    void onUpdate(apiKey.id, { name: name as string });
                  }}
                />
              </span>
            </div>

            <div {...stylex.props(styles.metaRow)}>
              <span {...stylex.props(styles.label)}>{t('apikey.list.columns.key')}</span>
              <span {...stylex.props(styles.value)}>
                {apiKey.isMine === false ? (
                  <span style={{ opacity: 0.5 }}>{`sk-lh-${'*'.repeat(12)}`}</span>
                ) : apiKey.keyDecryptionFailed ? (
                  <span title={t('apikey.display.unavailableDescription')}>
                    {t('apikey.display.unavailable')}
                  </span>
                ) : (
                  <ApiKeyDisplay apiKey={apiKey.key} />
                )}
              </span>
            </div>

            {apiKey.creator && (
              <div {...stylex.props(styles.metaRow)}>
                <span {...stylex.props(styles.label)}>{t('apikey.list.columns.creator')}</span>
                <span {...stylex.props(styles.value)}>{apiKey.creator}</span>
              </div>
            )}

            <div {...stylex.props(styles.metaRow)}>
              <span {...stylex.props(styles.label)}>{t('apikey.detail.createdAt')}</span>
              <span {...stylex.props(styles.value)}>{apiKey.createdAt.toLocaleString()}</span>
            </div>

            <div {...stylex.props(styles.metaRow)}>
              <span {...stylex.props(styles.label)}>{t('apikey.list.columns.lastUsedAt')}</span>
              <span {...stylex.props(styles.value)}>
                {apiKey.lastUsedAt?.toLocaleString() || t('apikey.display.neverUsed')}
              </span>
            </div>

            <div {...stylex.props(styles.metaRow)}>
              <span {...stylex.props(styles.label)}>{t('apikey.list.columns.expiresAt')}</span>
              <span {...stylex.props(styles.value)}>
                <EditableCell
                  disabled={!canEdit}
                  placeholder={t('apikey.display.neverExpires')}
                  type="date"
                  value={apiKey.expiresAt?.toLocaleString() || t('apikey.display.neverExpires')}
                  onSubmit={(expiresAt) => {
                    if (!canEdit || expiresAt === apiKey.expiresAt) return;
                    void onUpdate(apiKey.id, {
                      expiresAt: expiresAt ? new Date(expiresAt as string) : null,
                    });
                  }}
                />
              </span>
            </div>

            <div {...stylex.props(styles.metaRow)}>
              <span {...stylex.props(styles.label)}>{t('apikey.list.columns.status')}</span>
              <span {...stylex.props(styles.value)} title={canEdit ? undefined : manageTooltip}>
                <Switch
                  checked={!!apiKey.enabled}
                  disabled={!canEdit}
                  onChange={(checked) => {
                    if (!canEdit) return;
                    void onUpdate(apiKey.id, { enabled: checked });
                  }}
                />
              </span>
            </div>
          </Flexbox>

          <Flexbox gap={8}>
            <span {...stylex.props(styles.sectionTitle)}>
              {t('apikey.form.fields.scopes.label')}
            </span>
            <ApiKeyScopeEditor
              apiKey={apiKey}
              canEdit={canEdit}
              key={`${apiKey.id}-${apiKey.updatedAt.toISOString()}`}
              onUpdate={onUpdate}
            />
          </Flexbox>

          <Flexbox horizontal justify={'flex-end'}>
            <Button
              danger
              disabled={!canDelete}
              icon={Trash}
              title={canDelete ? t('apikey.list.actions.delete') : manageTooltip}
              variant="ghost"
              onClick={() =>
                confirmModal({
                  cancelText: t('apikey.list.actions.deleteConfirm.actions.cancel'),
                  content: t('apikey.list.actions.deleteConfirm.content'),
                  okButtonProps: { danger: true },
                  okText: t('apikey.list.actions.deleteConfirm.actions.ok'),
                  title: t('apikey.list.actions.deleteConfirm.title'),
                  onOk: async () => {
                    if (!canDelete) return;
                    await onDelete(apiKey.id);
                  },
                })
              }
            >
              {t('apikey.list.actions.delete')}
            </Button>
          </Flexbox>
        </Flexbox>
      )}
    </Drawer>
  );
};

export default ApiKeyDetail;
