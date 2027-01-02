'use client';

import type { MessageGlossaryRef, UserMemoryEntitySummary } from '@lobechat/types';
import { ActionIcon, Button, Freeze, Icon, Popover, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { BookTextIcon, CheckIcon, ExternalLinkIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { ENTITY_TYPE_LABEL_KEYS } from '@/features/MemoryGlossary/constants';
import { openCreateGlossaryModal } from '@/features/MemoryGlossary/modals';
import { GLOSSARY_PATH } from '@/features/ResourceHome/paths';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useCloseOnNavigate } from '@/hooks/useCloseOnNavigate';
import { useIsMobile } from '@/hooks/useIsMobile';
import { memoryEntityService } from '@/services/userMemory/entity';
import { openTrustedExternalUrl } from '@/utils/openTrustedExternalUrl';

import {
  invalidateGlossaryResolveCache,
  normalizeGlossaryKey,
  useGlossaryResolve,
} from './useGlossaryResolve';

const styles = stylex.create({
  chip: {
    appearance: 'none',
    backgroundColor: 'transparent',
    borderStyle: 'none',
    borderRadius: { 'default': null, ':focus-visible': '2px' },
    color: 'inherit',
    cursor: 'pointer',
    display: 'inline',
    font: 'inherit',
    outline: { 'default': null, ':focus-visible': `2px solid ${cssVar.colorPrimaryBorder}` },
    outlineOffset: { 'default': null, ':focus-visible': '2px' },
    paddingBlock: 0,
    paddingInline: 0,
    textDecorationColor: {
      'default': cssVar.colorTextTertiary,
      ':hover': cssVar.colorTextSecondary,
    },
    textDecorationLine: 'underline',
    textDecorationStyle: 'dashed',
    textDecorationThickness: '1px',
    textUnderlineOffset: '3px',
  },
  chipWrong: {
    textDecorationColor: {
      'default': cssVar.colorWarning,
      ':hover': cssVar.colorWarning,
    },
  },
  chipMissing: {
    textDecorationColor: {
      'default': cssVar.colorTextQuaternary,
      ':hover': cssVar.colorTextTertiary,
    },
  },
  icon: {
    color: cssVar.colorTextTertiary,
    marginInlineEnd: '4px',
    verticalAlign: '-0.15em',
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    paddingBlock: '16px',
    paddingInline: '16px',
    width: '320px',
  },
  head: {
    alignItems: 'flex-start',
    display: 'flex',
    gap: '8px',
    justifyContent: 'space-between',
  },
  headMain: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: '4px',
    minWidth: 0,
  },
  metaLine: {
    color: cssVar.colorTextTertiary,
    fontSize: '12px',
    lineHeight: '16px',
  },
  title: {
    color: cssVar.colorText,
    fontSize: '14px',
    fontWeight: 600,
    lineHeight: '20px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  def: {
    color: cssVar.colorTextSecondary,
    fontSize: '14px',
    lineHeight: '22px',
    marginBlock: 0,
    marginInline: 0,
  },
  notice: {
    backgroundColor: cssVar.colorBgContainerSecondary,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusSM,
    borderStyle: 'solid',
    borderWidth: '1px',
    color: cssVar.colorTextSecondary,
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    paddingBlock: '8px',
    paddingInline: '12px',
  },
  noticeText: {
    fontSize: '12px',
    lineHeight: '18px',
  },
  candidate: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    paddingBlockStart: '8px',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
  },
  footer: {
    alignItems: 'center',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
    display: 'flex',
    gap: '8px',
    justifyContent: 'space-between',
    paddingBlockStart: '8px',
  },
  aliases: {
    color: cssVar.colorTextTertiary,
    flex: '1',
    fontSize: '12px',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

export interface GlossaryTermElementProps {
  display?: string;
  glossaryRefs?: Record<string, MessageGlossaryRef>;
  id?: string;
  node?: { properties?: { display?: string; term?: string } };
  publicOnly?: boolean;
  term?: string;
}

const EntityCardBody = ({
  entity,
  onClose,
  onNavigateGlossary,
  wrongInput,
}: {
  entity: UserMemoryEntitySummary;
  onClose: () => void;
  onNavigateGlossary: () => void;
  wrongInput?: string;
}) => {
  const { t } = useTranslation('memory');
  const [verifying, setVerifying] = useState(false);

  const definition = entity.glossary?.shortDefinition || entity.description;
  const aliasText = entity.names
    .filter((n) => n.kind !== 'wrong')
    .map((n) => n.name)
    .slice(0, 3)
    .join('、');

  const handleVerify = async () => {
    setVerifying(true);
    try {
      await memoryEntityService.verify(entity.id);
      invalidateGlossaryResolveCache();
      toast.success({ title: t('glossary.toast.verified') });
    } catch {
      toast.error({ title: t('glossary.toast.actionFailed') });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div {...stylex.props(styles.card)}>
      {wrongInput && (
        <div {...stylex.props(styles.notice)}>
          <span {...stylex.props(styles.noticeText)}>
            {t('glossary.preview.wrongNameHint', { canonical: entity.name })}
          </span>
        </div>
      )}

      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.headMain)}>
          <span {...stylex.props(styles.metaLine)}>
            {t(ENTITY_TYPE_LABEL_KEYS[entity.type] as any)} ·{' '}
            {entity.visibility === 'public'
              ? t('glossary.scope.workspace')
              : t('glossary.scope.personal')}
          </span>
          <span {...stylex.props(styles.title)}>{entity.name}</span>
        </div>
        {entity.glossary?.url && (
          <ActionIcon
            icon={ExternalLinkIcon}
            size={'small'}
            title={t('glossary.form.url')}
            onClick={() => openTrustedExternalUrl(entity.glossary!.url!)}
          />
        )}
      </div>

      {definition && <p {...stylex.props(styles.def)}>{definition}</p>}

      {entity.aiGenerated && (
        <div {...stylex.props(styles.notice)}>
          <span {...stylex.props(styles.noticeText)}>{t('glossary.aiBanner.notice')}</span>
          <div>
            <Button
              icon={<Icon icon={CheckIcon} />}
              loading={verifying}
              size={'small'}
              onClick={handleVerify}
            >
              {t('glossary.actions.verify')}
            </Button>
          </div>
        </div>
      )}

      <div {...stylex.props(styles.footer)}>
        <span {...stylex.props(styles.aliases)}>
          {aliasText ? t('glossary.preview.aliases', { names: aliasText }) : ''}
        </span>
        <Button
          size={'small'}
          type={'text'}
          onClick={() => {
            onClose();
            onNavigateGlossary();
          }}
        >
          {t('glossary.preview.openInLibrary')}
        </Button>
      </div>
    </div>
  );
};

const GlossaryTermChip = ({
  display,
  glossaryRefs,
  id: messageId,
  node,
  publicOnly,
  term: directTerm,
}: GlossaryTermElementProps) => {
  const term = directTerm ?? node?.properties?.term ?? '';
  const label = display ?? node?.properties?.display ?? term;
  const { t } = useTranslation('memory');
  const isMobile = useIsMobile();
  const workspaceId = useActiveWorkspaceId();
  const navigate = useWorkspaceAwareNavigate();
  const [open, setOpen] = useState(false);
  const popoverKey = useCloseOnNavigate(open, () => setOpen(false));
  const initialRef = glossaryRefs?.[normalizeGlossaryKey(term)];
  const { isLoading, match } = useGlossaryResolve(term, {
    initialRef,
    messageId,
    publicOnly,
    revalidate: open,
  });

  if (!term) return null;

  const status = match?.status;
  const primary = match?.entities[0];

  const handleOpenLibrary = () => navigate(GLOSSARY_PATH);

  const handleQuickCreate = () => {
    setOpen(false);
    openCreateGlossaryModal({
      defaultName: term,
      hasWorkspace: Boolean(workspaceId),
      onCreate: async (params) => {
        const created = await memoryEntityService.create(params);
        invalidateGlossaryResolveCache();
        return created;
      },
      title: t('glossary.create.title'),
    });
  };

  let cardContent = (
    <div {...stylex.props(styles.card)}>
      <span {...stylex.props(styles.title)}>{term}</span>
      <span {...stylex.props(styles.metaLine)}>{t('glossary.preview.loading')}</span>
    </div>
  );

  if (!isLoading && status === 'resolved' && primary) {
    cardContent = (
      <EntityCardBody
        entity={primary}
        onClose={() => setOpen(false)}
        onNavigateGlossary={handleOpenLibrary}
      />
    );
  } else if (!isLoading && status === 'wrong_name' && primary) {
    cardContent = (
      <EntityCardBody
        entity={primary}
        wrongInput={term}
        onClose={() => setOpen(false)}
        onNavigateGlossary={handleOpenLibrary}
      />
    );
  } else if (!isLoading && status === 'ambiguous' && match) {
    cardContent = (
      <div {...stylex.props(styles.card)}>
        <div {...stylex.props(styles.headMain)}>
          <span {...stylex.props(styles.metaLine)}>
            {t('glossary.preview.ambiguous', { count: match.entities.length })}
          </span>
          <span {...stylex.props(styles.title)}>{term}</span>
        </div>
        {match.entities.slice(0, 4).map((entity) => (
          <div key={entity.id} {...stylex.props(styles.candidate)}>
            <span {...stylex.props(styles.title)}>{entity.name}</span>
            {(entity.glossary?.shortDefinition || entity.description) && (
              <p {...stylex.props(styles.def)}>
                {entity.glossary?.shortDefinition || entity.description}
              </p>
            )}
          </div>
        ))}
        <div {...stylex.props(styles.footer)}>
          <span />
          <Button
            size={'small'}
            type={'text'}
            onClick={() => {
              setOpen(false);
              handleOpenLibrary();
            }}
          >
            {t('glossary.preview.openInLibrary')}
          </Button>
        </div>
      </div>
    );
  } else if (!isLoading && status === 'not_found') {
    cardContent = (
      <div {...stylex.props(styles.card)}>
        <div {...stylex.props(styles.headMain)}>
          <span {...stylex.props(styles.metaLine)}>{t('glossary.preview.notFoundTitle')}</span>
          <span {...stylex.props(styles.title)}>{term}</span>
        </div>
        <p {...stylex.props(styles.def)}>{t('glossary.preview.notFoundDesc')}</p>
        <div {...stylex.props(styles.footer)}>
          <Button
            icon={<Icon icon={PlusIcon} />}
            size={'small'}
            type={'primary'}
            onClick={handleQuickCreate}
          >
            {t('glossary.preview.addTerm')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Popover
      content={<Freeze frozen={!open}>{cardContent}</Freeze>}
      key={popoverKey}
      mouseEnterDelay={0.25}
      open={open}
      placement={'top'}
      styles={{ content: { borderRadius: 12, overflow: 'hidden', padding: 0 } }}
      trigger={isMobile ? 'click' : 'hover'}
      onOpenChange={setOpen}
    >
      <button
        type={'button'}
        {...stylex.props(
          styles.chip,
          status === 'wrong_name' && styles.chipWrong,
          status === 'not_found' && styles.chipMissing,
        )}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Icon className={stylex.props(styles.icon).className} icon={BookTextIcon} />
        {label}
      </button>
    </Popover>
  );
};

export default GlossaryTermChip;
